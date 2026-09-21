#!/usr/bin/env bash
# Push Backend and/or Frontend Docker images to AWS ECR
set -euo pipefail

TARGET="${1:-all}"  # "all", "backend", or "frontend"
REGION="${AWS_REGION:-us-east-1}"
AWS_ACCOUNT_ID="${AWS_ACCOUNT_ID:-}"
PUBLIC_REGISTRY="${PUBLIC_REGISTRY:-public.ecr.aws/v0g9u1y5}"
BACKEND_REPO="email-automation-backend"
FRONTEND_REPO="email-automation-frontend"
TAG="${TAG:-latest}"
VITE_API_URL="${VITE_API_URL:-}"

# Check Docker
if ! command -v docker &> /dev/null; then
    echo "[ERROR] Docker is not installed or not running."
    exit 1
fi

# Check AWS CLI
if ! command -v aws &> /dev/null; then
    echo "[ERROR] AWS CLI is not installed."
    exit 1
fi

if [ -n "$PUBLIC_REGISTRY" ]; then
    REGISTRY_URL="$PUBLIC_REGISTRY"
    echo "Logging in to AWS Public ECR ($REGISTRY_URL)..."
    aws ecr-public get-login-password --region us-east-1 | docker login --username AWS --password-stdin "$REGISTRY_URL"
else
    # Detect AWS Account ID if not set
    if [ -z "$AWS_ACCOUNT_ID" ]; then
        echo "Detecting AWS Account ID..."
        AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query "Account" --output text | tr -d '[:space:]')
    fi

    REGISTRY_URL="${AWS_ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
    echo "Logging in to AWS Private ECR ($REGISTRY_URL)..."
    aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRY_URL"
fi

ensure_repo() {
    local repo_name="$1"
    if [ -n "$PUBLIC_REGISTRY" ]; then
        if ! aws ecr-public describe-repositories --repository-names "$repo_name" --region us-east-1 &> /dev/null; then
            echo "Creating public repository '$repo_name'..."
            aws ecr-public create-repository --repository-name "$repo_name" --region us-east-1 > /dev/null
        fi
    else
        if ! aws ecr describe-repositories --repository-names "$repo_name" --region "$REGION" &> /dev/null; then
            echo "Creating repository '$repo_name' in $REGION..."
            aws ecr create-repository --repository-name "$repo_name" --region "$REGION" --image-scanning-configuration scanOnPush=true > /dev/null
        fi
    fi
}

if [ "$TARGET" = "backend" ] || [ "$TARGET" = "all" ]; then
    echo "Processing Backend..."
    ensure_repo "$BACKEND_REPO"
    BACKEND_URI="${REGISTRY_URL}/${BACKEND_REPO}:${TAG}"
    docker build -t "$BACKEND_REPO" ./backend
    docker tag "${BACKEND_REPO}:latest" "$BACKEND_URI"
    docker push "$BACKEND_URI"
    echo "[SUCCESS] Backend pushed to $BACKEND_URI"
fi

if [ "$TARGET" = "frontend" ] || [ "$TARGET" = "all" ]; then
    echo "Processing Frontend..."
    ensure_repo "$FRONTEND_REPO"
    FRONTEND_URI="${REGISTRY_URL}/${FRONTEND_REPO}:${TAG}"
    if [ -n "$VITE_API_URL" ]; then
        docker build --build-arg "VITE_API_URL=$VITE_API_URL" -t "$FRONTEND_REPO" ./frontend
    else
        docker build -t "$FRONTEND_REPO" ./frontend
    fi
    docker tag "${FRONTEND_REPO}:latest" "$FRONTEND_URI"
    docker push "$FRONTEND_URI"
    echo "[SUCCESS] Frontend pushed to $FRONTEND_URI"
fi

echo "All requested images pushed to AWS ECR successfully."
