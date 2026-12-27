/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * @swagger
 * tags:
 *   - name: Delivery - Tasks
 *     description: Manages the lifecycle of tasks in the system.
 */

/**
 * @swagger
 * {
 *   "components": {
 *     "schemas": {
 *       "Task": {
 *         "type": "object",
 *         "properties": {
 *           "taskId": {
 *             "type": "string",
 *             "example": "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90"
 *           },
 *           "title": {
 *             "type": "string",
 *             "example": "Example title"
 *           },
 *           "project": {
 *             "type": "string",
 *             "example": "Example project"
 *           },
 *           "milestone": {
 *             "type": "string",
 *             "example": "Example milestone"
 *           },
 *           "isArchived": {
 *             "type": "boolean",
 *             "example": false
 *           },
 *           "version": {
 *             "type": "integer",
 *             "example": 1
 *           },
 *           "createdAt": {
 *             "type": "string",
 *             "format": "date-time"
 *           },
 *           "lastModifiedAt": {
 *             "type": "string",
 *             "format": "date-time"
 *           },
 *           "createdBy": {
 *             "$ref": "#/components/schemas/ActorSnapshot"
 *           },
 *           "lastModifiedBy": {
 *             "$ref": "#/components/schemas/ActorSnapshot"
 *           }
 *         }
 *       },
 *       "CreateTaskRequest": {
 *         "type": "object",
 *         "required": [
 *           "title",
 *           "project"
 *         ],
 *         "properties": {
 *           "title": {
 *             "type": "string",
 *             "example": "Example title"
 *           },
 *           "project": {
 *             "type": "string",
 *             "example": "Example project"
 *           },
 *           "milestone": {
 *             "type": "string",
 *             "example": "Example milestone"
 *           }
 *         }
 *       },
 *       "UpdateTaskRequest": {
 *         "type": "object",
 *         "properties": {
 *           "title": {
 *             "type": "string",
 *             "example": "Example title"
 *           },
 *           "project": {
 *             "type": "string",
 *             "example": "Example project"
 *           },
 *           "milestone": {
 *             "type": "string",
 *             "example": "Example milestone"
 *           }
 *         }
 *       },
 *       "ArchiveTaskRequest": {
 *         "type": "object",
 *         "required": [
 *           "reason"
 *         ],
 *         "properties": {
 *           "reason": {
 *             "type": "string",
 *             "example": "Superseded by a newer record."
 *           }
 *         }
 *       }
 *     }
 *   }
 * }
 */

/**
 * @swagger
 * /api/v1/tasks:
 *   get:
 *     summary: List tasks
 *     operationId: listTasks
 *     description: Returns a paginated, archive-filtered list. Requires task:read.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }
 *       - { in: query, name: sort, schema: { type: string, default: '-createdAt' } }
 *       - { in: query, name: includeArchived, schema: { type: boolean, default: false } }
 *       - { in: query, name: title, schema: {"type":"string"} }
 *       - { in: query, name: project, schema: {"type":"string"} }
 *       - { in: query, name: milestone, schema: {"type":"string"} }
 *     responses:
 *       200:
 *         description: Paginated result
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Task' }
 *                     meta: { $ref: '#/components/schemas/PaginationMeta' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   post:
 *     summary: Create a task
 *     operationId: createTask
 *     description: Creates a record and publishes the CREATED domain event. Requires task:create.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CreateTaskRequest' }
 *     responses:
 *       201:
 *         description: Task created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 */

/**
 * @swagger
 * /api/v1/tasks/{taskId}:
 *   get:
 *     summary: Get one task
 *     operationId: findTask
 *     description: Requires task:read.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: taskId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Task found
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Task' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   patch:
 *     summary: Update a task
 *     operationId: updateTask
 *     description: Partial update. Rejected when the record is archived. Requires task:update.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: taskId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateTaskRequest' }
 *     responses:
 *       200:
 *         description: Task updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 *   delete:
 *     summary: Permanently delete a task
 *     operationId: deleteTask
 *     description: Restricted (§15.5) — prefer archiving. Requires task:delete.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: taskId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Record permanently deleted }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/tasks/{taskId}/archive:
 *   patch:
 *     summary: Archive a task
 *     operationId: archiveTask
 *     description: Soft archive; the record stays queryable via includeArchived. Requires task:archive.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: taskId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ArchiveTaskRequest' }
 *     responses:
 *       200:
 *         description: Task archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/tasks/{taskId}/restore:
 *   patch:
 *     summary: Restore a task
 *     operationId: restoreTask
 *     description: Returns an archived record to its initial status. Requires task:restore.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: taskId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Task restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/tasks/bulk:
 *   post:
 *     summary: Bulk create tasks
 *     operationId: createTasks
 *     description: Up to 100 records per request. Requires task:create.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [items]
 *             properties:
 *               items:
 *                 type: array
 *                 maxItems: 100
 *                 items: { $ref: '#/components/schemas/CreateTaskRequest' }
 *     responses:
 *       201:
 *         description: Tasks created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   patch:
 *     summary: Bulk update tasks
 *     operationId: updateTasks
 *     description: Each item must carry its taskId. Requires task:update.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [items]
 *             properties:
 *               items:
 *                 type: array
 *                 items:
 *                   allOf:
 *                     - $ref: '#/components/schemas/UpdateTaskRequest'
 *                     - type: object
 *                       required: [taskId]
 *                       properties:
 *                         taskId: { type: string }
 *     responses:
 *       200:
 *         description: Tasks updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   delete:
 *     summary: Bulk permanent delete
 *     operationId: deleteTasks
 *     description: Restricted (§15.5). Requires task:delete.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids, reason]
 *             properties:
 *               ids: { type: array, items: { type: string } }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Records permanently deleted }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

/**
 * @swagger
 * /api/v1/tasks/bulk/archive:
 *   patch:
 *     summary: Bulk archive tasks
 *     operationId: archiveTasks
 *     description: Requires task:archive.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids, reason]
 *             properties:
 *               ids: { type: array, items: { type: string } }
 *               reason: { type: string }
 *     responses:
 *       200:
 *         description: Tasks archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

/**
 * @swagger
 * /api/v1/tasks/bulk/restore:
 *   patch:
 *     summary: Bulk restore tasks
 *     operationId: restoreTasks
 *     description: Requires task:restore.
 *     tags: [Delivery - Tasks]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids]
 *             properties:
 *               ids: { type: array, items: { type: string } }
 *     responses:
 *       200:
 *         description: Tasks restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Task' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

// This file exists only to carry @swagger annotations; swagger-jsdoc reads
// them from the comments above. It is derived from the module spec.
module.exports = {};
