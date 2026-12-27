package scaffold

import (
	"os/exec"
	"strings"
	"testing"
)

func TestRetentionFile(t *testing.T) {
	startProject(t)
	if strings.Count(read(t, "main.go"), "KIMEPOP_RETENTION_TOKEN_FILE") != 1 {
		t.Fatal("retention configuration escaped its command")
	}
	write(t, "retention_file_test.go", `package main
import(
 "bytes"
 "os"
 "path/filepath"
 "strings"
 "testing"
)
func TestRetentionInput(t *testing.T){
 check:=func(path string,want string,ok bool){
 t.Helper()
 token,err:=retentionInput(path,strings.NewReader("stdin"))
 if (err==nil)!=ok||string(token)!=want{t.Fatal("unexpected retention input")}
 }
 path:=filepath.Join(t.TempDir(),"key")
 check("","stdin",true)
 check(path,"",false)
 for _,data:=range []string{"mounted\n","",strings.Repeat("X",8194)}{
 if err:=os.WriteFile(path,[]byte(data),0600);err!=nil{t.Fatal(err)}
 if bytes.Equal([]byte(data),[]byte("mounted\n")){check(path,"mounted",true)}else{check(path,"",false)}
 }
}
`)
	c := exec.Command("go", "test", "-run", "^TestRetentionInput$", ".")
	if b, err := c.CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
}
