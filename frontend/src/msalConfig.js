import { PublicClientApplication } from '@azure/msal-browser';

export const msalConfig = {
  auth: {
    clientId: import.meta.env.VITE_AZURE_CLIENT_ID || 'a71c7875-3464-47ec-bea3-ffc58fe63913',
    authority: 'https://login.microsoftonline.com/common',
    redirectUri: window.location.origin,
    navigateToLoginRequestUrl: false,
  },
  cache: {
    cacheLocation: 'sessionStorage',
    storeAuthStateInCookie: false,
  },
  system: {
    allowNativeBroker: false, // Disables native broker on Windows to avoid popup lock conflicts
  },
};

export const loginRequest = {
  scopes: [
    'openid',
    'profile',
    'email',
    'offline_access',
    'Mail.ReadWrite',
    'Mail.Send',
    'User.Read',
  ],
};

export const msalInstance = new PublicClientApplication(msalConfig);
let isInitialized = false;

// Clear any stuck interaction status in sessionStorage
export const clearMsalInteractionStatus = () => {
  try {
    const keysToRemove = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key && (key.includes('interaction.status') || key.includes('interaction_status'))) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch (e) {
    console.warn('Could not clear sessionStorage interaction keys:', e);
  }
};

export const getMsalInstance = async () => {
  if (!isInitialized) {
    await msalInstance.initialize();
    await msalInstance.handleRedirectPromise().catch(() => {});
    isInitialized = true;
  }
  return msalInstance;
};
