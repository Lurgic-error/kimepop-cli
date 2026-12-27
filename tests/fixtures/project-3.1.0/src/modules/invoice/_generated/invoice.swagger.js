/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * @swagger
 * tags:
 *   - name: Billing - Invoices
 *     description: Manages the lifecycle of invoices in the system.
 */

/**
 * @swagger
 * {
 *   "components": {
 *     "schemas": {
 *       "Invoice": {
 *         "type": "object",
 *         "properties": {
 *           "invoiceId": {
 *             "type": "string",
 *             "example": "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90"
 *           },
 *           "number": {
 *             "type": "string",
 *             "example": "Example number"
 *           },
 *           "total": {
 *             "type": "number",
 *             "example": 1
 *           },
 *           "issuedOn": {
 *             "type": "string",
 *             "format": "date-time",
 *             "example": "2026-04-27T00:00:00.000Z"
 *           },
 *           "cancelReason": {
 *             "type": "string",
 *             "example": "Example cancelReason"
 *           },
 *           "status": {
 *             "type": "string",
 *             "enum": [
 *               "draft",
 *               "issued",
 *               "paid",
 *               "cancelled",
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
 *       "CreateInvoiceRequest": {
 *         "type": "object",
 *         "required": [
 *           "number",
 *           "total"
 *         ],
 *         "properties": {
 *           "number": {
 *             "type": "string",
 *             "example": "Example number"
 *           },
 *           "total": {
 *             "type": "number",
 *             "example": 1
 *           },
 *           "issuedOn": {
 *             "type": "string",
 *             "format": "date-time",
 *             "example": "2026-04-27T00:00:00.000Z"
 *           },
 *           "cancelReason": {
 *             "type": "string",
 *             "example": "Example cancelReason"
 *           }
 *         }
 *       },
 *       "UpdateInvoiceRequest": {
 *         "type": "object",
 *         "properties": {
 *           "number": {
 *             "type": "string",
 *             "example": "Example number"
 *           },
 *           "total": {
 *             "type": "number",
 *             "example": 1
 *           },
 *           "issuedOn": {
 *             "type": "string",
 *             "format": "date-time",
 *             "example": "2026-04-27T00:00:00.000Z"
 *           },
 *           "cancelReason": {
 *             "type": "string",
 *             "example": "Example cancelReason"
 *           }
 *         }
 *       },
 *       "ArchiveInvoiceRequest": {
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
 *       },
 *       "ChangeInvoiceStatusRequest": {
 *         "type": "object",
 *         "required": [
 *           "status"
 *         ],
 *         "properties": {
 *           "status": {
 *             "type": "string",
 *             "enum": [
 *               "draft",
 *               "issued",
 *               "paid",
 *               "cancelled"
 *             ]
 *           },
 *           "reason": {
 *             "type": "string",
 *             "example": "Work signed off."
 *           }
 *         }
 *       }
 *     }
 *   }
 * }
 */

/**
 * @swagger
 * /api/v1/invoices:
 *   get:
 *     summary: List invoices
 *     operationId: listInvoices
 *     description: Returns a paginated, archive-filtered list. Requires invoice:read.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }
 *       - { in: query, name: sort, schema: { type: string, default: '-createdAt' } }
 *       - { in: query, name: includeArchived, schema: { type: boolean, default: false } }
 *       - { in: query, name: number, schema: {"type":"string"} }
 *       - { in: query, name: cancelReason, schema: {"type":"string"} }
 *       - { in: query, name: status, schema: { type: string, enum: ["draft","issued","paid","cancelled","archived"] } }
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
 *                       items: { $ref: '#/components/schemas/Invoice' }
 *                     meta: { $ref: '#/components/schemas/PaginationMeta' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   post:
 *     summary: Create an invoice
 *     operationId: createInvoice
 *     description: Creates a record and publishes the CREATED domain event. Requires invoice:create.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CreateInvoiceRequest' }
 *     responses:
 *       201:
 *         description: Invoice created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 */

/**
 * @swagger
 * /api/v1/invoices/{invoiceId}:
 *   get:
 *     summary: Get one invoice
 *     operationId: findInvoice
 *     description: Requires invoice:read.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: invoiceId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Invoice found
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Invoice' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   patch:
 *     summary: Update an invoice
 *     operationId: updateInvoice
 *     description: Partial update. Rejected when the record is archived. Requires invoice:update.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: invoiceId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateInvoiceRequest' }
 *     responses:
 *       200:
 *         description: Invoice updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 *   delete:
 *     summary: Permanently delete an invoice
 *     operationId: deleteInvoice
 *     description: Restricted (§15.5) — prefer archiving. Requires invoice:delete.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: invoiceId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Record permanently deleted }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/invoices/{invoiceId}/archive:
 *   patch:
 *     summary: Archive an invoice
 *     operationId: archiveInvoice
 *     description: Soft archive; the record stays queryable via includeArchived. Requires invoice:archive.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: invoiceId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ArchiveInvoiceRequest' }
 *     responses:
 *       200:
 *         description: Invoice archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/invoices/{invoiceId}/restore:
 *   patch:
 *     summary: Restore an invoice
 *     operationId: restoreInvoice
 *     description: Returns an archived record to its initial status. Requires invoice:restore.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: invoiceId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Invoice restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/invoices/{invoiceId}/status:
 *   patch:
 *     summary: Change the status of an invoice
 *     operationId: changeInvoiceStatus
 *     description: Moves the record along its status lifecycle (§6.4); the transition table, managed statuses and the archive route are enforced. Requires invoice:changeStatus.
 *     tags: [Billing - Invoices]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: invoiceId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ChangeInvoiceStatusRequest' }
 *     responses:
 *       200:
 *         description: Invoice status changed
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 *       422: { $ref: '#/components/responses/BusinessRuleError' }
 */

/**
 * @swagger
 * /api/v1/invoices/bulk:
 *   post:
 *     summary: Bulk create invoices
 *     operationId: createInvoices
 *     description: Up to 100 records per request. Requires invoice:create.
 *     tags: [Billing - Invoices]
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
 *                 items: { $ref: '#/components/schemas/CreateInvoiceRequest' }
 *     responses:
 *       201:
 *         description: Invoices created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   patch:
 *     summary: Bulk update invoices
 *     operationId: updateInvoices
 *     description: Each item must carry its invoiceId. Requires invoice:update.
 *     tags: [Billing - Invoices]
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
 *                     - $ref: '#/components/schemas/UpdateInvoiceRequest'
 *                     - type: object
 *                       required: [invoiceId]
 *                       properties:
 *                         invoiceId: { type: string }
 *     responses:
 *       200:
 *         description: Invoices updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   delete:
 *     summary: Bulk permanent delete
 *     operationId: deleteInvoices
 *     description: Restricted (§15.5). Requires invoice:delete.
 *     tags: [Billing - Invoices]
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
 * /api/v1/invoices/bulk/archive:
 *   patch:
 *     summary: Bulk archive invoices
 *     operationId: archiveInvoices
 *     description: Requires invoice:archive.
 *     tags: [Billing - Invoices]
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
 *         description: Invoices archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

/**
 * @swagger
 * /api/v1/invoices/bulk/restore:
 *   patch:
 *     summary: Bulk restore invoices
 *     operationId: restoreInvoices
 *     description: Requires invoice:restore.
 *     tags: [Billing - Invoices]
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
 *         description: Invoices restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Invoice' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

// This file exists only to carry @swagger annotations; swagger-jsdoc reads
// them from the comments above. It is derived from the module spec.
module.exports = {};
