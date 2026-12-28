# Check and exchange approval files

Open a saved Go or Node.js service and choose **Workflows → Workflow files** in the status transitions header. In a workspace open the individual service first. Choose the operator’s source project for local tools. A deployment view cannot run these commands.

This drawer handles independent approval documents. Use **Status transitions** to edit the module itself. Importing a file never changes service code, grants access or executes a task.

| Tool | Input | Outcome |
|---|---|---|
| **Check** | Workflow JSON | Checks the workflow name, version, stages, permission rules, conditions and review groups. |
| **Simulate** | Workflow JSON and example facts JSON | Shows selected groups in stage order, including vote counts. Download the full routing plan as JSON. |
| **BPMN** | A workflow JSON or Kimepop BPMN file | Exports sequential human tasks to BPMN or imports them to workflow JSON. |
| **Editor** | No input required | Prepares a copy of the built-in offline HTML editor. Open it in your browser and save the plan as JSON. |

Choose UTF-8 files up to 1 MiB each. Keep credentials and personal data out of example files. The local operator host runs the Go CLI in an isolated temporary folder with a minimal project configuration. It receives only the selected documents for that task. It does not run your application, install packages or query its database.

## Try a plan

Save the following as `approval.json`. This independent form of the Go workflow library uses a permission per group.

```json
{
  "name": "approval",
  "version": 1,
  "stages": [
    {
      "id": "review",
      "groups": [
        { "id": "finance", "permission": "order:approve", "quorum": 1 }
      ]
    }
  ]
}
```

Save `{}` as `facts.json` for an unconditional plan. For a conditional plan use a JSON object with string values for each fact it reads. **Simulate** should select the finance group and require one vote for this example. It previews up to twelve matching groups. The full plan is available through **Download JSON**.

BPMN conversion accepts a sequential human-task profile with one group and one reviewer at each stage. Keep conditional rules, parallel groups, department restrictions and higher vote counts in JSON. Export reimports the XML and checks the task sequence and permissions before offering the download.

## Edit offline

Choose **Editor** and open the downloaded HTML in your browser. Move stages with **Move up** and **Move down**. Use distinct stage IDs across the workflow and distinct group IDs within each stage. **Download JSON** focuses the first invalid field and explains what to change. After correcting it, download the plan and use **Check** before sharing it. Save before closing the page.

## Manage a preparation

**Hide** or Escape returns to the module while the local job runs. Choose **Workflow files** again to see the result. **Cancel preparation** abandons that result without starting a download. **Discard** clears prepared output. Switching tools clears the selection and leaving the page releases the files. A stale service revision blocks download. Reopen the project and check the chosen files again.

## Terminal

Use the [Go workflow guide](GO.md#design-and-simulate-a-workflow) for the native Go commands. The Node.js launcher supports the same five file operations from a saved service root. Both the console and the Node.js launcher need a matching trusted `kimepop-go` executable installed outside the service. Set `KIMEPOP_GO` to its absolute path if it is outside the search path.

```sh
kimepop workflow validate approval.json
kimepop workflow simulate approval.json facts.json
kimepop workflow export-bpmn approval.json
kimepop workflow import-bpmn approval.bpmn
kimepop workflow design editor.html
```

The first four commands print their result. Save the exported XML as `approval.bpmn` before importing it. Use paths relative to the project, without links. The last command creates a new HTML file at the service root and refuses to replace an existing file. Refresh a previously opened project after adding files. Keep authored files when regenerating.

These tools operate on standalone plans. The service keeps its own transition graph and policy. Running a plan against example facts grants no access and records no decision. Use the shared status and rule editors to change the running service through reviewed generation.
