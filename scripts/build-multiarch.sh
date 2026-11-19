#!/bin/bash
# Script para construir imagem Docker multi-arch

set -e

IMAGE_NAME="info-tech-bi/cnpj-etl"
IMAGE_TAG="${1:-latest}"

echo "=== Construindo imagem Docker multi-arch ==="
echo "Imagem: ${IMAGE_NAME}:${IMAGE_TAG}"
echo "Plataformas: linux/amd64, linux/arm64"
echo ""

# Verifica se buildx está disponível
if ! docker buildx version > /dev/null 2>&1; then
    echo "Erro: docker buildx não está disponível"
    echo "Instale com: docker buildx install"
    exit 1
fi

# Cria builder se não existir
if ! docker buildx inspect multiarch-builder > /dev/null 2>&1; then
    echo "Criando builder multiarch-builder..."
    docker buildx create --name multiarch-builder --use
fi

docker buildx use multiarch-builder

# Build para múltiplas arquiteturas
echo "Iniciando build..."
docker buildx build \
    --platform linux/amd64,linux/arm64 \
    --tag ${IMAGE_NAME}:${IMAGE_TAG} \
    --tag ${IMAGE_NAME}:latest \
    --file Dockerfile \
    --load \
    .

echo ""
echo "=== Build concluído ==="
echo "Imagem disponível: ${IMAGE_NAME}:${IMAGE_TAG}"
echo ""
echo "Para testar:"
echo "  docker run --rm ${IMAGE_NAME}:${IMAGE_TAG} --help"
echo ""
echo "Para executar pipeline SP food service:"
echo "  docker-compose up"
