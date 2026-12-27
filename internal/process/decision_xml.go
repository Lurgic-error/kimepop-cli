package process

import (
	"encoding/json"
	"encoding/xml"
	"io"
	"strings"
)

type element struct {
	name       string
	attributes map[string]string
	children   []*element
	text       strings.Builder
}

// Parse a bounded, closed XML vocabulary. No external references, scripts,
// extension elements, directives or application-defined entities.
func parseXML(in io.Reader, namespace string, allowed map[string]string) (*element, error) {
	limit := &io.LimitedReader{R: in, N: (1 << 20) + 1}
	d := xml.NewDecoder(limit)
	root := &element{}
	stack := []*element{root}
	count := 0
	for {
		tok, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errRule
		}
		parent := stack[len(stack)-1]
		switch v := tok.(type) {
		case xml.StartElement:
			attrs, ok := allowed[v.Name.Local]
			count++
			if !ok || v.Name.Space != namespace || len(stack) > 20 || count > 8192 {
				return nil, errRule
			}
			e := &element{name: v.Name.Local, attributes: map[string]string{}}
			for _, attr := range v.Attr {
				if attr.Name.Space == "xmlns" || attr.Name.Space == "" && attr.Name.Local == "xmlns" {
					continue
				}
				k := attr.Name.Local
				if _, exists := e.attributes[k]; exists || attr.Name.Space != "" || !strings.Contains(" "+attrs+" ", " "+k+" ") {
					return nil, errRule
				}
				e.attributes[k] = attr.Value
			}
			parent.children = append(parent.children, e)
			stack = append(stack, e)
		case xml.EndElement:
			stack = stack[:len(stack)-1]
		case xml.CharData:
			if parent.name == "text" || parent.name == "documentation" {
				parent.text.Write(v)
			} else if strings.TrimSpace(string(v)) != "" {
				return nil, errRule
			}
		case xml.Comment:
		case xml.ProcInst:
			if v.Target != "xml" || count > 0 {
				return nil, errRule
			}
		default:
			return nil, errRule
		}
	}
	if limit.N <= 0 || len(root.children) != 1 || len(stack) != 1 {
		return nil, errRule
	}
	return root.children[0], nil
}
func (e *element) child(i int, name string) *element {
	if e == nil || i >= len(e.children) || e.children[i].name != name {
		return nil
	}
	return e.children[i]
}
func (e *element) single(name string) *element {
	if e == nil || len(e.children) != 1 {
		return nil
	}
	return e.child(0, name)
}
func (e *element) literal() string {
	text := e.single("text")
	if text == nil || len(text.children) != 0 {
		return ""
	}
	return strings.TrimSpace(text.text.String())
}

// ImportDMN accepts one UNIQUE numeric decision table with a string result.
// Comparisons are the only supported unary tests. No evaluation of FEEL code.
func ImportDMN(in io.Reader) (Table, error) {
	root, err := parseXML(in, "https://www.omg.org/spec/DMN/20191111/MODEL/", map[string]string{
		"definitions": "id name namespace", "decision": "id name", "decisionTable": "id hitPolicy", "input": "id label", "inputExpression": "id typeRef", "text": "", "output": "id name typeRef", "rule": "id", "inputEntry": "id", "outputEntry": "id",
	})
	if err != nil || root.name != "definitions" {
		return nil, errRule
	}
	table := root.single("decision").single("decisionTable")
	if table == nil || table.attributes["hitPolicy"] != "UNIQUE" {
		return nil, errRule
	}
	expr := table.child(0, "input").single("inputExpression")
	output := table.child(1, "output")
	if expr == nil || expr.attributes["typeRef"] != "number" || output == nil || output.attributes["typeRef"] != "string" || len(output.children) != 0 {
		return nil, errRule
	}
	var rules Table
	for _, entry := range table.children[2:] {
		if entry.name != "rule" || len(entry.children) != 2 {
			return nil, errRule
		}
		raw := entry.child(0, "inputEntry").literal()
		var op string
		for _, prefix := range []string{">=", "<=", ">", "<", "="} {
			if rest, ok := strings.CutPrefix(raw, prefix); ok {
				op = map[string]string{">=": "gte", "<=": "lte", ">": "gt", "<": "lt", "=": "equal"}[prefix]
				raw = strings.TrimSpace(rest)
				break
			}
		}
		var value string
		if json.Unmarshal([]byte(entry.child(1, "outputEntry").literal()), &value) != nil {
			return nil, errRule
		}
		rules = append(rules, Rule{ID: entry.attributes["id"], When: []Condition{{expr.literal(), op, raw}}, Unique: true, Result: value})
	}
	if err := rules.Validate(); err != nil {
		return nil, err
	}
	return rules, nil
}
