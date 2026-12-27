package scaffold

import "testing"

func TestIntegrationPackaging(t *testing.T) {
	startProject(t)
	mustContain(t, read(t, ".dockerignore"), "!integrations/", "!integrations/contracts.json")
	mustContain(t, read(t, "Dockerfile"), "if [ -f integrations/contracts.json ]", "COPY --from=build /runtime/integrations/ /integrations/")
}
