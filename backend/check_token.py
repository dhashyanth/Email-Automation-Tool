from graph_auth import get_graph_token
import jwt
import json

try:
    token = get_graph_token()
    decoded = jwt.decode(token, options={"verify_signature": False})
    print("Token acquired successfully.")
    print("Roles in token:", decoded.get("roles", []))
except Exception as e:
    print("Error:", e)
