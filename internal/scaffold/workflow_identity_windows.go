package scaffold

import (
	"fmt"
	"os"
	"syscall"
)

func workflowFileIdentity(file *os.File, info os.FileInfo) (string, error) {
	var id syscall.ByHandleFileInformation
	if syscall.GetFileInformationByHandle(syscall.Handle(file.Fd()), &id) != nil || (!info.IsDir() && id.NumberOfLinks != 1) {
		return "", errWorkflowChanged
	}
	return fmt.Sprintf("%d:%d:%d", id.VolumeSerialNumber, id.FileIndexHigh, id.FileIndexLow), nil
}
