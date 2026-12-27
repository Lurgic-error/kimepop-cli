package documents

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"maps"
	"slices"
	"strings"
)

const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

func rel(kind, file string) string {
	return `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="` + relationships + "/" + kind + `" Target="` + file + `"/></Relationships>`
}

func office(rows [][]string, format string) ([]byte, error) {
	var body strings.Builder
	parts := map[string]string{}
	path, typ := "word/document.xml", "wordprocessingml.document"
	extra := ""
	if format == "docx" {
		body.WriteString(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`)
		for _, r := range rows {
			body.WriteString(`<w:p><w:r><w:t xml:space="preserve">`)
			if err := xml.EscapeText(&body, []byte(strings.Join(r, "    "))); err != nil {
				return nil, err
			}
			body.WriteString("</w:t></w:r></w:p>")
		}
		body.WriteString("</w:body></w:document>")
	} else {
		path, typ = "xl/workbook.xml", "spreadsheetml.sheet"
		const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
		parts[path] = `<workbook xmlns="` + ss + `" xmlns:r="` + relationships + `"><sheets><sheet name="Records" sheetId="1" r:id="rId1"/></sheets></workbook>`
		parts["xl/_rels/workbook.xml.rels"] = rel("worksheet", "worksheets/sheet1.xml")
		extra = `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
		body.WriteString(`<worksheet xmlns="` + ss + `"><sheetData>`)
		for i, row := range rows {
			fmt.Fprintf(&body, `<row r="%d">`, i+1)
			for j, cell := range row {
				fmt.Fprintf(&body, `<c r="%c%d" t="inlineStr"><is><t xml:space="preserve">`, 'A'+j, i+1)
				if err := xml.EscapeText(&body, []byte(cell)); err != nil {
					return nil, err
				}
				body.WriteString("</t></is></c>")
			}
			body.WriteString("</row>")
		}
		body.WriteString("</sheetData></worksheet>")
	}
	parts["_rels/.rels"] = rel("officeDocument", path)
	parts["[Content_Types].xml"] = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/` + path + `" ContentType="application/vnd.openxmlformats-officedocument.` + typ + `.main+xml"/>` + extra + "</Types>"
	if format == "xlsx" {
		path = "xl/worksheets/sheet1.xml"
	}
	parts[path] = body.String()
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	for _, name := range slices.Sorted(maps.Keys(parts)) {
		w, err := z.Create(name)
		if err != nil {
			return nil, err
		}
		if _, err = w.Write([]byte(xml.Header + parts[name])); err != nil {
			return nil, err
		}
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
