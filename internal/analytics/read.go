package analytics

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"io"
	"strconv"
	"strings"
)

func xmlRows(data []byte) ([]map[string]string, error) {
	d := xml.NewDecoder(bytes.NewReader(data))
	var rows []map[string]string
	var key string
	var r map[string]string
	depth := 0
	ended := false
	for {
		token, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errInput
		}
		switch t := token.(type) {
		case xml.StartElement:
			if t.Name.Space != "" || len(t.Attr) > 0 || ended {
				return nil, errInput
			}
			depth++
			switch depth {
			case 1:
				if t.Name.Local != "rows" {
					return nil, errInput
				}
			case 2:
				if t.Name.Local != "row" {
					return nil, errInput
				}
				r = map[string]string{}
			case 3:
				key = t.Name.Local
				if _, exists := r[key]; exists {
					return nil, errInput
				}
				r[key] = ""
			default:
				return nil, errInput
			}
		case xml.CharData:
			if depth == 3 {
				if len(r[key])+len(t) > 65535 {
					return nil, errInput
				}
				r[key] += string(t)
			} else if strings.TrimSpace(string(t)) != "" {
				return nil, errInput
			}
		case xml.EndElement:
			if depth == 2 {
				rows = append(rows, r)
			}
			depth--
			ended = depth == 0
		case xml.ProcInst:
			if t.Target != "xml" || depth != 0 || ended {
				return nil, errInput
			}
		default:
			return nil, errInput
		}
	}
	if !ended {
		return nil, errInput
	}
	return rows, nil
}

type cell struct {
	Type    string  `xml:"t,attr"`
	Ref     string  `xml:"r,attr"`
	Value   string  `xml:"v"`
	Text    string  `xml:"is>t"`
	Formula *string `xml:"f"`
}

func column(ref string) int {
	n := 0
	for _, c := range ref {
		if c < 'A' || c > 'Z' {
			break
		}
		n = n*26 + int(c-'A'+1)
		if n > 128 {
			return -1
		}
	}
	return n - 1
}

// A bounded single-sheet data profile. Never execute workbook formulas,
// scripts, relationships, or resolve external data.
func workbook(data []byte) ([][]string, error) {
	z, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(z.File) > 256 {
		return nil, errInput
	}
	var shared struct {
		Values []string `xml:"si>t"`
	}
	var sheet struct {
		Rows []struct {
			Cells []cell `xml:"c"`
		} `xml:"sheetData>row"`
	}
	seen := map[string]bool{}
	for _, entry := range z.File {
		name := entry.Name
		if seen[name] || strings.Contains(strings.ToLower(name), "vbaproject") || strings.HasPrefix(name, "xl/externalLinks/") {
			return nil, errInput
		}
		seen[name] = true
		var target any
		switch name {
		case "xl/worksheets/sheet1.xml":
			target = &sheet
		case "xl/sharedStrings.xml":
			target = &shared
		default:
			if strings.HasPrefix(name, "xl/worksheets/sheet") && strings.HasSuffix(name, ".xml") {
				return nil, errInput
			}
			continue
		}
		if entry.UncompressedSize64 > 16<<20 {
			return nil, errInput
		}
		f, err := entry.Open()
		if err != nil {
			return nil, err
		}
		raw, err := io.ReadAll(io.LimitReader(f, (16<<20)+1))
		f.Close()
		if err != nil || len(raw) > 16<<20 || xml.Unmarshal(raw, target) != nil {
			return nil, errInput
		}
	}
	if len(sheet.Rows) > 52000 {
		return nil, errInput
	}
	var out [][]string
	for _, line := range sheet.Rows {
		var row []string
		for _, c := range line.Cells {
			i := column(c.Ref)
			if i < len(row) || i >= 128 || c.Formula != nil {
				return nil, errInput
			}
			for len(row) < i {
				row = append(row, "")
			}
			value := c.Value
			switch c.Type {
			case "s":
				n, err := strconv.Atoi(value)
				if err != nil || n < 0 || n >= len(shared.Values) {
					return nil, errInput
				}
				value = shared.Values[n]
			case "inlineStr":
				value = c.Text
			case "", "str", "b", "n", "d":
			default:
				return nil, errInput
			}
			row = append(row, value)
		}
		out = append(out, row)
	}
	return out, nil
}
