package scaffold

import "testing"

func TestNestedObjectShorthand(t *testing.T) {
	t.Chdir(t.TempDir())
	run(t, true, "new", "sample")
	t.Chdir("sample")
	for _, s := range []string{"bad:object()", "bad:object(sku:string,sku:number)", "bad:object(x:ref(account))", "bad:object(name:string"} {
		run(t, false, "m", "bad", "--fields", s)
	}
	run(t, true, "m", "order", "--fields", "lines:object(sku:string!,tags:string[],details:object(count:integer!,size:enum(S,M))!)[]!")
	run(t, true, "generate")
	mustContain(t, read(t, "internal/modules/order/order.spec.json"), "properties", "count", "size", "array")
}
