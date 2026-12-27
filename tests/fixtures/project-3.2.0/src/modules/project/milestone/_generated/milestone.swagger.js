/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * @swagger
 * tags:
 *   - name: Delivery - Milestones
 *     description: Manages the lifecycle of milestones in the system.
 */

/**
 * @swagger
 * {
 *   "components": {
 *     "schemas": {
 *       "Milestone": {
 *         "type": "object",
 *         "properties": {
 *           "milestoneId": {
 *             "type": "string",
 *             "example": "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90"
 *           },
 *           "project": {
 *             "type": "string",
 *             "example": "Example project"
 *           },
 *           "title": {
 *             "type": "string",
 *             "example": "Example title"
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
 *       "CreateMilestoneRequest": {
 *         "type": "object",
 *         "required": [
 *           "project",
 *           "title"
 *         ],
 *         "properties": {
 *           "project": {
 *             "type": "string",
 *             "example": "Example project"
 *           },
 *           "title": {
 *             "type": "string",
 *             "example": "Example title"
 *           }
 *         }
 *       },
 *       "UpdateMilestoneRequest": {
 *         "type": "object",
 *         "properties": {
 *           "title": {
 *             "type": "string",
 *             "example": "Example title"
 *           }
 *         }
 *       },
 *       "ArchiveMilestoneRequest": {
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
 * /api/v1/projects/milestones:
 *   get:
 *     summary: List milestones
 *     operationId: listMilestones
 *     description: Returns a paginated, archive-filtered list. Requires milestone:read.
 *     tags: [Delivery - Milestones]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }
 *       - { in: query, name: sort, schema: { type: string, default: '-createdAt' } }
 *       - { in: query, name: includeArchived, schema: { type: boolean, default: false } }
 *       - { in: query, name: project, schema: {"type":"string"} }
 *       - { in: query, name: title, schema: {"type":"string"} }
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
 *                       items: { $ref: '#/components/schemas/Milestone' }
 *                     meta: { $ref: '#/components/schemas/PaginationMeta' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   post:
 *     summary: Create a milestone
 *     operationId: createMilestone
 *     description: Creates a record and publishes the CREATED domain event. Requires milestone:create.
 *     tags: [Delivery - Milestones]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CreateMilestoneRequest' }
 *     responses:
 *       201:
 *         description: Milestone created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 */

/**
 * @swagger
 * /api/v1/projects/milestones/{milestoneId}:
 *   get:
 *     summary: Get one milestone
 *     operationId: findMilestone
 *     description: Requires milestone:read.
 *     tags: [Delivery - Milestones]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: milestoneId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Milestone found
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Milestone' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   patch:
 *     summary: Update a milestone
 *     operationId: updateMilestone
 *     description: Partial update. Rejected when the record is archived. Requires milestone:update.
 *     tags: [Delivery - Milestones]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: milestoneId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateMilestoneRequest' }
 *     responses:
 *       200:
 *         description: Milestone updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 *   delete:
 *     summary: Permanently delete a milestone
 *     operationId: deleteMilestone
 *     description: Restricted (§15.5) — prefer archiving. Requires milestone:delete.
 *     tags: [Delivery - Milestones]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: milestoneId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Record permanently deleted }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/projects/milestones/{milestoneId}/archive:
 *   patch:
 *     summary: Archive a milestone
 *     operationId: archiveMilestone
 *     description: Soft archive; the record stays queryable via includeArchived. Requires milestone:archive.
 *     tags: [Delivery - Milestones]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: milestoneId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ArchiveMilestoneRequest' }
 *     responses:
 *       200:
 *         description: Milestone archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/projects/milestones/{milestoneId}/restore:
 *   patch:
 *     summary: Restore a milestone
 *     operationId: restoreMilestone
 *     description: Returns an archived record to its initial status. Requires milestone:restore.
 *     tags: [Delivery - Milestones]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: milestoneId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Milestone restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/projects/milestones/bulk:
 *   post:
 *     summary: Bulk create milestones
 *     operationId: createMilestones
 *     description: Up to 100 records per request. Requires milestone:create.
 *     tags: [Delivery - Milestones]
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
 *                 items: { $ref: '#/components/schemas/CreateMilestoneRequest' }
 *     responses:
 *       201:
 *         description: Milestones created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   patch:
 *     summary: Bulk update milestones
 *     operationId: updateMilestones
 *     description: Each item must carry its milestoneId. Requires milestone:update.
 *     tags: [Delivery - Milestones]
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
 *                     - $ref: '#/components/schemas/UpdateMilestoneRequest'
 *                     - type: object
 *                       required: [milestoneId]
 *                       properties:
 *                         milestoneId: { type: string }
 *     responses:
 *       200:
 *         description: Milestones updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   delete:
 *     summary: Bulk permanent delete
 *     operationId: deleteMilestones
 *     description: Restricted (§15.5). Requires milestone:delete.
 *     tags: [Delivery - Milestones]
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
 * /api/v1/projects/milestones/bulk/archive:
 *   patch:
 *     summary: Bulk archive milestones
 *     operationId: archiveMilestones
 *     description: Requires milestone:archive.
 *     tags: [Delivery - Milestones]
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
 *         description: Milestones archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

/**
 * @swagger
 * /api/v1/projects/milestones/bulk/restore:
 *   patch:
 *     summary: Bulk restore milestones
 *     operationId: restoreMilestones
 *     description: Requires milestone:restore.
 *     tags: [Delivery - Milestones]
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
 *         description: Milestones restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Milestone' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

// This file exists only to carry @swagger annotations; swagger-jsdoc reads
// them from the comments above. It is derived from the module spec.
module.exports = {};
