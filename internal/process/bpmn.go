package process

import (
	"encoding/xml"
	"fmt"
	"io"
	"strconv"
	"strings"
)

const bpmnNS = "http://www.omg.org/spec/BPMN/20100524/MODEL"

func escape(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// BPMN exports the sequential human-task profile. Approval policies outside
// this subset must never be lost through a format conversion.
func (w Workflow) BPMN() (string, error) {
	if err := w.Validate(); err != nil {
		return "", err
	}
	var b strings.Builder
	fmt.Fprintf(&b, `<definitions xmlns="%s" id="definitions" targetNamespace="urn:kimepop:workflow"><process id="workflow_%s" name="v%d" isExecutable="false"><startEvent id="begin"/>`, bpmnNS, w.Name, w.Version)
	previous := "begin"
	for i, s := range w.Stages {
		g := s.Groups[0]
		if s.Exclusive || len(s.Groups) != 1 || g.Quorum != 1 || len(g.When) != 0 || g.Role != "" || g.Department != "" {
			return "", errFlow
		}
		fmt.Fprintf(&b, `<userTask id="step_%s" name="%s"><documentation>%s</documentation></userTask><sequenceFlow id="edge_%d" sourceRef="%s" targetRef="step_%s"/>`, s.ID, g.ID, escape(g.Permission), i, previous, s.ID)
		previous = "step_" + s.ID
	}
	fmt.Fprintf(&b, `<endEvent id="end"/><sequenceFlow id="edge_%d" sourceRef="%s" targetRef="end"/></process></definitions>`, len(w.Stages), previous)
	return b.String(), nil
}
func ImportBPMN(in io.Reader) (Workflow, error) {
	root, err := parseXML(in, bpmnNS, map[string]string{"definitions": "id targetNamespace", "process": "id name isExecutable", "startEvent": "id", "endEvent": "id", "userTask": "id name", "documentation": "", "sequenceFlow": "id sourceRef targetRef"})
	if err != nil || root.name != "definitions" {
		return Workflow{}, errFlow
	}
	p := root.single("process")
	if p == nil || p.attributes["isExecutable"] != "false" {
		return Workflow{}, errFlow
	}
	w := Workflow{Name: strings.TrimPrefix(p.attributes["id"], "workflow_")}
	w.Version, err = strconv.Atoi(strings.TrimPrefix(p.attributes["name"], "v"))
	if err != nil {
		return Workflow{}, errFlow
	}
	var start, end string
	tasks := map[string]Stage{}
	next := map[string]string{}
	seen := map[string]bool{root.attributes["id"]: true, p.attributes["id"]: true}
	for _, e := range p.children {
		id := e.attributes["id"]
		if id == "" || seen[id] || e.name != "userTask" && len(e.children) != 0 {
			return Workflow{}, errFlow
		}
		seen[id] = true
		switch e.name {
		case "startEvent":
			if start != "" {
				return Workflow{}, errFlow
			}
			start = id
		case "endEvent":
			if end != "" {
				return Workflow{}, errFlow
			}
			end = id
		case "userTask":
			doc := e.single("documentation")
			if doc == nil || len(doc.children) != 0 {
				return Workflow{}, errFlow
			}
			tasks[id] = Stage{ID: strings.TrimPrefix(id, "step_"), Groups: []ReviewGroup{{ID: e.attributes["name"], Permission: strings.TrimSpace(doc.text.String()), Quorum: 1}}}
		case "sequenceFlow":
			a, b := e.attributes["sourceRef"], e.attributes["targetRef"]
			if a == "" || b == "" || next[a] != "" {
				return Workflow{}, errFlow
			}
			next[a] = b
		default:
			return Workflow{}, errFlow
		}
	}
	if start == "" || end == "" || len(next) != len(tasks)+1 {
		return Workflow{}, errFlow
	}
	for n := next[start]; n != end; n = next[n] {
		task, ok := tasks[n]
		if !ok {
			return Workflow{}, errFlow
		}
		w.Stages = append(w.Stages, task)
		delete(tasks, n)
	}
	if len(tasks) != 0 || w.Validate() != nil {
		return Workflow{}, errFlow
	}
	return w, nil
}
