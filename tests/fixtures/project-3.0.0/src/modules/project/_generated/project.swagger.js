/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * @swagger
 * tags:
 *   - name: Delivery - Projects
 *     description: Manages the lifecycle of projects in the system.
 */

/**
 * @swagger
 * {
 *   "components": {
 *     "schemas": {
 *       "Project": {
 *         "type": "object",
 *         "properties": {
 *           "projectId": {
 *             "type": "string",
 *             "example": "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90"
 *           },
 *           "name": {
 *             "type": "string",
 *             "example": "Example name"
 *           },
 *           "currency": {
 *             "type": "string",
 *             "enum": [
 *               "TZS",
 *               "USD"
 *             ],
 *             "example": "TZS"
 *           },
 *           "status": {
 *             "type": "string",
 *             "enum": [
 *               "draft",
 *               "active",
 *               "closed",
 *               "archived"
 *             ]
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
 *       "CreateProjectRequest": {
 *         "type": "object",
 *         "required": [
 *           "name",
 *           "currency"
 *         ],
 *         "properties": {
 *           "name": {
 *             "type": "string",
 *             "example": "Example name"
 *           },
 *           "currency": {
 *             "type": "string",
 *             "enum": [
 *               "TZS",
 *               "USD"
 *             ],
 *             "example": "TZS"
 *           }
 *         }
 *       },
 *       "UpdateProjectRequest": {
 *         "type": "object",
 *         "properties": {
 *           "name": {
 *             "type": "string",
 *             "example": "Example name"
 *           },
 *           "currency": {
 *             "type": "string",
 *             "enum": [
 *               "TZS",
 *               "USD"
 *             ],
 *             "example": "TZS"
 *           }
 *         }
 *       },
 *       "ArchiveProjectRequest": {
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
 * /api/v1/projects:
 *   get:
 *     summary: List projects
 *     description: Returns a paginated, archive-filtered list. Requires project:read.
 *     tags: [Delivery - Projects]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }
 *       - { in: query, name: sort, schema: { type: string, default: '-createdAt' } }
 *       - { in: query, name: includeArchived, schema: { type: boolean, default: false } }
 *       - { in: query, name: name, schema: {"type":"string"} }
 *       - { in: query, name: currency, schema: {"type":"string","enum":["TZS","USD"]} }
 *       - { in: query, name: status, schema: { type: string, enum: ["draft","active","closed","archived"] } }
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
 *                       items: { $ref: '#/components/schemas/Project' }
 *                     meta: { $ref: '#/components/schemas/PaginationMeta' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   post:
 *     summary: Create a project
 *     description: Creates a record and publishes the CREATED domain event. Requires project:create.
 *     tags: [Delivery - Projects]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CreateProjectRequest' }
 *     responses:
 *       201:
 *         description: Project created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 */

/**
 * @swagger
 * /api/v1/projects/{projectId}:
 *   get:
 *     summary: Get one project
 *     description: Requires project:read.
 *     tags: [Delivery - Projects]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: projectId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Project found
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Project' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   patch:
 *     summary: Update a project
 *     description: Partial update. Rejected when the record is archived. Requires project:update.
 *     tags: [Delivery - Projects]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: projectId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateProjectRequest' }
 *     responses:
 *       200:
 *         description: Project updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 *   delete:
 *     summary: Permanently delete a project
 *     description: Restricted (§15.5) — prefer archiving. Requires project:delete.
 *     tags: [Delivery - Projects]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: projectId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Record permanently deleted }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/projects/{projectId}/archive:
 *   patch:
 *     summary: Archive a project
 *     description: Soft archive; the record stays queryable via includeArchived. Requires project:archive.
 *     tags: [Delivery - Projects]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: projectId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ArchiveProjectRequest' }
 *     responses:
 *       200:
 *         description: Project archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/projects/{projectId}/restore:
 *   patch:
 *     summary: Restore a project
 *     description: Returns an archived record to its initial status. Requires project:restore.
 *     tags: [Delivery - Projects]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: projectId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Project restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/projects/bulk:
 *   post:
 *     summary: Bulk create projects
 *     description: Up to 100 records per request. Requires project:create.
 *     tags: [Delivery - Projects]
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
 *                 items: { $ref: '#/components/schemas/CreateProjectRequest' }
 *     responses:
 *       201:
 *         description: Projects created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   patch:
 *     summary: Bulk update projects
 *     description: Each item must carry its projectId. Requires project:update.
 *     tags: [Delivery - Projects]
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
 *                     - $ref: '#/components/schemas/UpdateProjectRequest'
 *                     - type: object
 *                       required: [projectId]
 *                       properties:
 *                         projectId: { type: string }
 *     responses:
 *       200:
 *         description: Projects updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   delete:
 *     summary: Bulk permanent delete
 *     description: Restricted (§15.5). Requires project:delete.
 *     tags: [Delivery - Projects]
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
 * /api/v1/projects/bulk/archive:
 *   patch:
 *     summary: Bulk archive projects
 *     description: Requires project:archive.
 *     tags: [Delivery - Projects]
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
 *         description: Projects archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

/**
 * @swagger
 * /api/v1/projects/bulk/restore:
 *   patch:
 *     summary: Bulk restore projects
 *     description: Requires project:restore.
 *     tags: [Delivery - Projects]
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
 *         description: Projects restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Project' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

// This file exists only to carry @swagger annotations; swagger-jsdoc reads
// them from the comments above. It is derived from the module spec.
module.exports = {};
