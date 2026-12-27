package scaffold

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/robertkrimen/otto/ast"
	"github.com/robertkrimen/otto/parser"
	"github.com/robertkrimen/otto/token"
)

// Parse the syntax tree without an interpreter. Accept a single assignment
// of literal data, preserving declaration order for display-field selection.
func declaration(raw []byte) ([]byte, error) {
	program, err := parser.ParseFileWithSourceMap(nil, "spec.js", raw, nil, 0)
	if err != nil {
		return nil, err
	}
	invalid := fmt.Errorf("expected a static module.exports object")
	var out bytes.Buffer
	for i, stmt := range program.Body {
		expr, ok := stmt.(*ast.ExpressionStatement)
		if !ok {
			return nil, invalid
		}
		if directive, ok := expr.Expression.(*ast.StringLiteral); i == 0 && ok && directive.Value == "use strict" {
			continue
		}
		a, ok := expr.Expression.(*ast.AssignExpression)
		if !ok || a.Operator != token.ASSIGN || i != len(program.Body)-1 {
			return nil, invalid
		}
		target, ok := a.Left.(*ast.DotExpression)
		if !ok || target.Identifier.Name != "exports" {
			return nil, invalid
		}
		module, ok := target.Left.(*ast.Identifier)
		if !ok || module.Name != "module" {
			return nil, invalid
		}
		if _, ok := a.Right.(*ast.ObjectLiteral); !ok {
			return nil, invalid
		}
		if err := writeLiteral(&out, a.Right); err != nil {
			return nil, err
		}
	}
	if out.Len() == 0 {
		return nil, invalid
	}
	return out.Bytes(), nil
}

func writeLiteral(out *bytes.Buffer, expr ast.Expression) error {
	var value any
	switch node := expr.(type) {
	case *ast.ObjectLiteral:
		seen := map[string]bool{}
		out.WriteByte('{')
		for i, prop := range node.Value {
			if prop.Kind != "value" || seen[prop.Key] {
				return fmt.Errorf("unexpected or duplicated property %s", prop.Key)
			}
			seen[prop.Key] = true
			if i > 0 {
				out.WriteByte(',')
			}
			key, _ := json.Marshal(prop.Key)
			out.Write(key)
			out.WriteByte(':')
			if err := writeLiteral(out, prop.Value); err != nil {
				return fmt.Errorf("%s: %w", prop.Key, err)
			}
		}
		out.WriteByte('}')
		return nil
	case *ast.ArrayLiteral:
		out.WriteByte('[')
		for i, item := range node.Value {
			if i > 0 {
				out.WriteByte(',')
			}
			if err := writeLiteral(out, item); err != nil {
				return err
			}
		}
		out.WriteByte(']')
		return nil
	case *ast.RegExpLiteral:
		if strings.Trim(node.Flags, "ims") != "" {
			return fmt.Errorf("unsupported regular expression flags")
		}
		value = node.Pattern
		if node.Flags != "" {
			value = "(?" + node.Flags + ")" + node.Pattern
		}
	case *ast.StringLiteral:
		value = node.Value
	case *ast.BooleanLiteral:
		value = node.Value
	case *ast.NumberLiteral:
		value = node.Value
	case *ast.NullLiteral:
		value = nil
	case *ast.UnaryExpression:
		if _, ok := node.Operand.(*ast.NumberLiteral); !ok || node.Operator != token.MINUS {
			return fmt.Errorf("expected negative number")
		}
		out.WriteByte('-')
		return writeLiteral(out, node.Operand)
	default:
		return fmt.Errorf("only literal JavaScript values can be imported")
	}
	data, err := json.Marshal(value)
	if err == nil {
		out.Write(data)
	}
	return err
}

func keysInOrder(raw []byte) []string {
	var doc struct {
		Fields json.RawMessage `json:"fields"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(doc.Fields))
	if first, err := dec.Token(); err != nil || first != json.Delim('{') {
		return nil
	}
	var keys []string
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return nil
		}
		if err := dec.Decode(new(json.RawMessage)); err != nil {
			return nil
		}
		keys = append(keys, key.(string))
	}
	return keys
}
