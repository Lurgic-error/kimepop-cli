package main

import (
	"fmt"
	"github.com/Lurgic-error/kimepop-cli/gui"
	"github.com/Lurgic-error/kimepop-cli/internal/scaffold"
	"os"
)

func main() {
	args := os.Args[1:]
	var err error
	if len(args) > 0 && args[0] == "--offline" {
		args = args[1:]
		err = scaffold.OfflineCommand(args)
	}
	if len(args) > 0 && args[0] == "gui" && err == nil {
		err = gui.Run(args[1:])
	} else if len(args) == 1 && args[0] == "build-service" && err == nil {
		err = gui.BuildService(os.Stdin)
	} else if len(args) == 1 && args[0] == "preview-index" && err == nil {
		err = gui.PreviewIndex(os.Stdin, os.Stdout)
	} else if len(args) > 0 && err == nil && (args[0] == "build-design" || args[0] == "indexes" || args[0] == "oidc-profile" ||
		args[0] == "source-history" || args[0] == "recover-source" || args[0] == "workspace-status" || args[0] == "tenant-operation") {
		err = gui.RunCompanion(args)
	} else if err == nil {
		err = scaffold.RunWithDocumentCopy(args, os.Stdout, gui.RunDocumentCopy)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "kimepop-go:", err)
		os.Exit(1)
	}
}
