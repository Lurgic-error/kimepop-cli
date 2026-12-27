FROM golang:1.26 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN mkdir -p /runtime/integrations && \
    if [ -f integrations/contracts.json ]; then cp integrations/contracts.json /runtime/integrations/; fi
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -ldflags="-s -w" -o /api .
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /api /api
COPY --from=build /runtime/integrations/ /integrations/
USER 65532:65532
ENTRYPOINT ["/api"]
