package documents

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"html"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-pdf/fpdf"
)

type Block struct{ Text, If string }
type Template struct {
	Name, Kind, Organization, Header, Footer, Title, Signature, Watermark string
	Version                                                               int
	Blocks                                                                []Block
	Columns                                                               []string
}
type Input struct {
	Number string
	Fields map[string]string
	Rows   [][]string
}

var slot = regexp.MustCompile(`\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}`)

func (t Template) lines(p Operator, tenant string, in Input) ([][]string, error) {
	if p.ID == "" || p.Tenant != tenant || tenant == "" || !slices.Contains(p.Grants, "generate") || !code.MatchString(in.Number) || !code.MatchString(t.Name) || t.Version <= 0 || !slices.Contains([]string{"receipt", "certificate", "licence", "invoice", "letter"}, t.Kind) || len(t.Blocks) > 128 || len(in.Rows) > 5000 || len(t.Columns) > 26 || t.Signature != "" && (p.Automated || !slices.Contains(p.Grants, "sign")) {
		return nil, errDocument
	}
	rows := [][]string{{t.Organization}, {t.Header}, {t.Title, in.Number}, {t.Watermark}}
	for _, b := range t.Blocks {
		if b.If != "" && in.Fields[b.If] != "true" {
			continue
		}
		if len(b.Text) > 4096 {
			return nil, errDocument
		}
		missing := false
		line := slot.ReplaceAllStringFunc(b.Text, func(key string) string {
			v, ok := in.Fields[key[2:len(key)-2]]
			if !ok || len(v) > 4096 {
				missing = true
				return ""
			}
			return v
		})
		if missing || strings.Contains(line, "{{") || strings.Contains(line, "}}") {
			return nil, errDocument
		}
		rows = append(rows, []string{line})
	}
	if len(t.Columns) > 0 {
		rows = append(rows, t.Columns)
	}
	for _, r := range in.Rows {
		if len(r) == 0 || len(r) != len(t.Columns) {
			return nil, errDocument
		}
		rows = append(rows, r)
	}
	rows = append(rows, []string{t.Signature}, []string{t.Footer})
	total := 0
	for _, r := range rows {
		for _, s := range r {
			total += len(s)
			if total > 2<<20 || len(s) > 4096 || !utf8.ValidString(s) || strings.IndexFunc(s, unicode.IsControl) >= 0 {
				return nil, errDocument
			}
		}
	}
	return rows, nil
}
func (t Template) Batch(p Operator, tenant, format string, batch []Input) ([][]byte, error) {
	if len(batch) == 0 || len(batch) > 100 {
		return nil, errDocument
	}
	result := make([][]byte, len(batch))
	total := 0
	for i, in := range batch {
		data, err := t.Render(p, tenant, format, in)
		if err != nil {
			return nil, err
		}
		total += len(data)
		if total > 32<<20 {
			return nil, errDocument
		}
		result[i] = data
	}
	return result, nil
}
func (t Template) Render(p Operator, tenant, format string, in Input) ([]byte, error) {
	rows, err := t.lines(p, tenant, in)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	switch format {
	case "html":
		buf.WriteString(`<!doctype html><html lang="en"><meta charset="utf-8"><title>` + html.EscapeString(t.Title) + `</title><body><table>`)
		for _, row := range rows {
			buf.WriteString("<tr>")
			for _, cell := range row {
				buf.WriteString("<td>" + html.EscapeString(cell) + "</td>")
			}
			buf.WriteString("</tr>")
		}
		buf.WriteString("</table></body></html>")
	case "csv":
		w := csv.NewWriter(&buf)
		for _, row := range rows {
			safe := slices.Clone(row)
			for i, cell := range safe {
				trimmed := strings.TrimSpace(cell)
				if trimmed != "" && strings.ContainsAny(trimmed[:1], "=+-@") {
					safe[i] = "'" + cell
				}
			}
			if err = w.Write(safe); err != nil {
				return nil, err
			}
		}
		w.Flush()
		if err = w.Error(); err != nil {
			return nil, err
		}
	case "pdf":
		pdf := fpdf.New("P", "mm", "A4", "")
		pdf.SetMargins(20, 28, 20)
		pdf.SetAutoPageBreak(true, 22)
		tr := pdf.UnicodeTranslatorFromDescriptor("")
		for _, row := range rows {
			for _, s := range row {
				if strings.IndexFunc(s, func(r rune) bool { return r > 255 }) >= 0 {
					return nil, errDocument
				}
			}
		}
		pdf.SetHeaderFunc(func() {
			pdf.SetFont("Helvetica", "B", 15)
			pdf.SetTextColor(17, 53, 74)
			pdf.Text(20, 13, tr(t.Organization))
			pdf.SetFont("Helvetica", "", 10)
			pdf.Text(20, 20, tr(t.Header))
			if t.Watermark != "" {
				pdf.TransformBegin()
				pdf.TransformRotate(35, 105, 150)
				pdf.SetTextColor(225, 229, 232)
				pdf.SetFont("Helvetica", "B", 42)
				pdf.Text(40, 150, tr(t.Watermark))
				pdf.TransformEnd()
			}
			pdf.SetTextColor(15, 31, 41)
		})
		pdf.SetFooterFunc(func() {
			pdf.SetY(-16)
			pdf.SetFont("Helvetica", "", 9)
			pdf.CellFormat(0, 8, tr(t.Footer)+"    "+strconv.Itoa(pdf.PageNo()), "", 0, "R", false, 0, "")
		})
		pdf.AddPage()
		pdf.SetFont("Helvetica", "B", 16)
		pdf.MultiCell(0, 10, tr(t.Title+"   "+in.Number), "", "L", false)
		pdf.SetFont("Helvetica", "", 11)
		for _, row := range rows[4 : len(rows)-1] {
			pdf.MultiCell(0, 7, tr(strings.Join(row, "     ")), "", "L", false)
		}
		if err = pdf.Output(&buf); err != nil {
			return nil, err
		}
	case "docx", "xlsx":
		return office(rows, format)
	default:
		return nil, fmt.Errorf("unsupported document format")
	}
	return buf.Bytes(), nil
}
