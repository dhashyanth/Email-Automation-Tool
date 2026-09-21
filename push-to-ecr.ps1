<#
.SYNOPSIS
    Builds and pushes the Backend and/or Frontend Docker images to AWS ECR.

.DESCRIPTION
    Automates AWS ECR login, repository verification/creation, image building,
    tagging, and pushing for the Email Automation Tool.

.EXAMPLE
    .\push-to-ecr.ps1 -Target backend -Region us-east-1
    .\push-to-ecr.ps1 -Target frontend -Region us-east-1 -ViteApiUrl "https://api.yourdomain.com/api"
    .\push-to-ecr.ps1 -Target all -Region ap-south-1
#>

param(
    [ValidateSet("all", "backend", "frontend")]
    [string]$Target = "all",

    [string]$AwsAccountId,
    [string]$Region = "us-east-1",
    [string]$BackendRepo = "email-automation-backend",
    [string]$FrontendRepo = "email-automation-frontend",
    [string]$Tag = "latest",
    [string]$ViteApiUrl = "",
    [string]$PublicRegistry = "public.ecr.aws/v0g9u1y5"
)

$ErrorActionPreference = "Stop"

# Automatically refresh PATH in current PowerShell session
$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")

# Known default paths fallback
if (Test-Path "C:\Program Files\Amazon\AWSCLIV2") {
    if ($env:Path -notlike "*AWSCLIV2*") {
        $env:Path = "C:\Program Files\Amazon\AWSCLIV2;" + $env:Path
    }
}
if (Test-Path "C:\Program Files\Docker\Docker\resources\bin") {
    if ($env:Path -notlike "*Docker\resources\bin*") {
        $env:Path = "C:\Program Files\Docker\Docker\resources\bin;" + $env:Path
    }
}

function Write-Step ($message) {
    Write-Host "`n====> $message" -ForegroundColor Cyan
}

function Write-Success ($message) {
    Write-Host " [SUCCESS] $message" -ForegroundColor Green
}

function Write-Warn ($message) {
    Write-Host " [WARNING] $message" -ForegroundColor Yellow
}

# 1. Validate Docker
Write-Step "Checking Docker status..."
try {
    docker --version | Out-Null
} catch {
    Write-Host "Error: Docker is not installed or not running. Please install and start Docker Desktop first." -ForegroundColor Red
    exit 1
}

# 2. Validate AWS CLI
Write-Step "Checking AWS CLI..."
try {
    aws --version | Out-Null
} catch {
    Write-Host "Error: AWS CLI is not installed or not in PATH." -ForegroundColor Red
    Write-Host "Install AWS CLI from: https://aws.amazon.com/cli/ or run: winget install Amazon.AWSCLI" -ForegroundColor Yellow
    exit 1
}

if ($PublicRegistry) {
    $RegistryUrl = $PublicRegistry
    Write-Step "Authenticating Docker with AWS Public ECR ($RegistryUrl)..."
    try {
        $loginPassword = aws ecr-public get-login-password --region us-east-1
        $loginResult = $loginPassword | docker login --username AWS --password-stdin $RegistryUrl 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw $loginResult
        }
        Write-Success "Logged in to Public ECR successfully."
    } catch {
        Write-Warn "Standard docker login encountered credential store error. Applying direct auth fallback..."
        try {
            python -c @"
import subprocess, base64, json, os
token = subprocess.check_output(['aws', 'ecr-public', 'get-login-password', '--region', 'us-east-1'], text=True).strip()
auth_str = base64.b64encode(f'AWS:{token}'.encode()).decode()
cfg_path = os.path.expanduser('~/.docker/config.json')
cfg = {}
if os.path.exists(cfg_path):
    with open(cfg_path, 'r', encoding='utf-8') as f:
        cfg = json.load(f)
cfg.setdefault('auths', {})['$RegistryUrl'] = {'auth': auth_str}
cfg['auths']['public.ecr.aws'] = {'auth': auth_str}
with open(cfg_path, 'w', encoding='utf-8') as f:
    json.dump(cfg, f, indent=2)
"@
            Write-Success "Logged in to Public ECR successfully via config auth."
        } catch {
            Write-Host "Error logging into Public ECR: $_" -ForegroundColor Red
            exit 1
        }
    }
} else {
    # 3. Retrieve or Confirm AWS Account ID
    if (-not $AwsAccountId) {
        Write-Host "Detecting AWS Account ID via AWS STS..." -ForegroundColor Gray
        try {
            $AwsAccountId = (aws sts get-caller-identity --query "Account" --output text).Trim()
            Write-Host "Detected AWS Account: $AwsAccountId" -ForegroundColor Green
        } catch {
            Write-Host "Error: Failed to obtain AWS Account ID from AWS STS. Please run 'aws configure' first or pass -AwsAccountId <12-digits>." -ForegroundColor Red
            exit 1
        }
    }

    $RegistryUrl = "$AwsAccountId.dkr.ecr.$Region.amazonaws.com"

    # 4. Authenticate Docker with AWS Private ECR
    Write-Step "Authenticating Docker with AWS Private ECR ($RegistryUrl)..."
    try {
        $loginPassword = aws ecr get-login-password --region $Region
        $loginPassword | docker login --username AWS --password-stdin $RegistryUrl
        Write-Success "Logged in to Private ECR successfully."
    } catch {
        Write-Host "Error logging into ECR. Please ensure your AWS credentials have ecr:GetAuthorizationToken permissions." -ForegroundColor Red
        exit 1
    }
}

# Helper function to ensure an ECR repository exists
function Ensure-EcrRepo ($repoName) {
    if ($PublicRegistry) {
        Write-Host "Checking if Public ECR repository '$repoName' exists..." -ForegroundColor Gray
        $repoExists = aws ecr-public describe-repositories --repository-names $repoName --region us-east-1 2>$null
        if (-not $repoExists) {
            Write-Warn "Public repository '$repoName' does not exist. Creating..."
            aws ecr-public create-repository --repository-name $repoName --region us-east-1 | Out-Null
            Write-Success "Public repository '$repoName' created successfully."
        }
    } else {
        Write-Host "Checking if ECR repository '$repoName' exists..." -ForegroundColor Gray
        $repoExists = aws ecr describe-repositories --repository-names $repoName --region $Region 2>$null
        if (-not $repoExists) {
            Write-Warn "Repository '$repoName' does not exist in $Region. Creating repository..."
            aws ecr create-repository --repository-name $repoName --region $Region --image-scanning-configuration scanOnPush=true | Out-Null
            Write-Success "Repository '$repoName' created successfully."
        } else {
            Write-Success "Repository '$repoName' exists."
        }
    }
}

# 5. Push Backend
if ($Target -eq "backend" -or $Target -eq "all") {
    Write-Step "Processing Backend..."
    Ensure-EcrRepo $BackendRepo

    $BackendImageUri = "$RegistryUrl/${BackendRepo}:${Tag}"
    
    Write-Host "Building backend Docker image..." -ForegroundColor Gray
    docker build -t $BackendRepo ./backend
    
    Write-Host "Tagging image as $BackendImageUri..." -ForegroundColor Gray
    docker tag "${BackendRepo}:latest" $BackendImageUri
    
    Write-Host "Pushing $BackendImageUri to AWS ECR..." -ForegroundColor Gray
    docker push $BackendImageUri
    Write-Success "Backend successfully pushed to: $BackendImageUri"
}

# 6. Push Frontend
if ($Target -eq "frontend" -or $Target -eq "all") {
    Write-Step "Processing Frontend..."
    Ensure-EcrRepo $FrontendRepo

    $FrontendImageUri = "$RegistryUrl/${FrontendRepo}:${Tag}"
    
    Write-Host "Building frontend Docker image..." -ForegroundColor Gray
    if ($ViteApiUrl) {
        Write-Host "Injecting build-arg VITE_API_URL=$ViteApiUrl" -ForegroundColor Gray
        docker build --build-arg "VITE_API_URL=$ViteApiUrl" -t $FrontendRepo ./frontend
    } else {
        docker build -t $FrontendRepo ./frontend
    }
    
    Write-Host "Tagging image as $FrontendImageUri..." -ForegroundColor Gray
    docker tag "${FrontendRepo}:latest" $FrontendImageUri
    
    Write-Host "Pushing $FrontendImageUri to AWS ECR..." -ForegroundColor Gray
    docker push $FrontendImageUri
    Write-Success "Frontend successfully pushed to: $FrontendImageUri"
}

Write-Step "Deployment summary"
Write-Host "AWS Region: $Region" -ForegroundColor Cyan
if ($Target -eq "backend" -or $Target -eq "all") {
    Write-Host "Backend Image : $RegistryUrl/${BackendRepo}:${Tag}" -ForegroundColor Green
}
if ($Target -eq "frontend" -or $Target -eq "all") {
    Write-Host "Frontend Image: $RegistryUrl/${FrontendRepo}:${Tag}" -ForegroundColor Green
}
Write-Host "`nAll operations completed successfully." -ForegroundColor Green
