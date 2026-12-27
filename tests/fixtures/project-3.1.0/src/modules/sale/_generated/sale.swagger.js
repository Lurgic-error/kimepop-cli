/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

/**
 * @swagger
 * tags:
 *   - name: Billing - Sales
 *     description: Manages the lifecycle of sales in the system.
 */

/**
 * @swagger
 * {
 *   "components": {
 *     "schemas": {
 *       "Sale": {
 *         "type": "object",
 *         "properties": {
 *           "saleId": {
 *             "type": "string",
 *             "example": "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90"
 *           },
 *           "amount": {
 *             "type": "number",
 *             "example": 1
 *           },
 *           "invoice": {
 *             "type": "string",
 *             "example": "Example invoice"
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
 *       "CreateSaleRequest": {
 *         "type": "object",
 *         "required": [
 *           "amount"
 *         ],
 *         "properties": {
 *           "amount": {
 *             "type": "number",
 *             "example": 1
 *           },
 *           "invoice": {
 *             "type": "string",
 *             "example": "Example invoice"
 *           }
 *         }
 *       },
 *       "UpdateSaleRequest": {
 *         "type": "object",
 *         "properties": {
 *           "amount": {
 *             "type": "number",
 *             "example": 1
 *           },
 *           "invoice": {
 *             "type": "string",
 *             "example": "Example invoice"
 *           }
 *         }
 *       },
 *       "ArchiveSaleRequest": {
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
 * /api/v1/sales:
 *   get:
 *     summary: List sales
 *     operationId: listSales
 *     description: Returns a paginated, archive-filtered list. Requires sale:read.
 *     tags: [Billing - Sales]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }
 *       - { in: query, name: sort, schema: { type: string, default: '-createdAt' } }
 *       - { in: query, name: includeArchived, schema: { type: boolean, default: false } }
 *       - { in: query, name: invoice, schema: {"type":"string"} }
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
 *                       items: { $ref: '#/components/schemas/Sale' }
 *                     meta: { $ref: '#/components/schemas/PaginationMeta' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   post:
 *     summary: Create a sale
 *     operationId: createSale
 *     description: Creates a record and publishes the CREATED domain event. Requires sale:create.
 *     tags: [Billing - Sales]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/CreateSaleRequest' }
 *     responses:
 *       201:
 *         description: Sale created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 */

/**
 * @swagger
 * /api/v1/sales/{saleId}:
 *   get:
 *     summary: Get one sale
 *     operationId: findSale
 *     description: Requires sale:read.
 *     tags: [Billing - Sales]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: saleId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Sale found
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Sale' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   patch:
 *     summary: Update a sale
 *     operationId: updateSale
 *     description: Partial update. Rejected when the record is archived. Requires sale:update.
 *     tags: [Billing - Sales]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: saleId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/UpdateSaleRequest' }
 *     responses:
 *       200:
 *         description: Sale updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *       409: { $ref: '#/components/responses/ConflictError' }
 *   delete:
 *     summary: Permanently delete a sale
 *     operationId: deleteSale
 *     description: Restricted (§15.5) — prefer archiving. Requires sale:delete.
 *     tags: [Billing - Sales]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: saleId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Record permanently deleted }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/sales/{saleId}/archive:
 *   patch:
 *     summary: Archive a sale
 *     operationId: archiveSale
 *     description: Soft archive; the record stays queryable via includeArchived. Requires sale:archive.
 *     tags: [Billing - Sales]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: saleId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/ArchiveSaleRequest' }
 *     responses:
 *       200:
 *         description: Sale archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/sales/{saleId}/restore:
 *   patch:
 *     summary: Restore a sale
 *     operationId: restoreSale
 *     description: Returns an archived record to its initial status. Requires sale:restore.
 *     tags: [Billing - Sales]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: saleId, required: true, schema: { type: string } }
 *     responses:
 *       200:
 *         description: Sale restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 */

/**
 * @swagger
 * /api/v1/sales/bulk:
 *   post:
 *     summary: Bulk create sales
 *     operationId: createSales
 *     description: Up to 100 records per request. Requires sale:create.
 *     tags: [Billing - Sales]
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
 *                 items: { $ref: '#/components/schemas/CreateSaleRequest' }
 *     responses:
 *       201:
 *         description: Sales created
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *   patch:
 *     summary: Bulk update sales
 *     operationId: updateSales
 *     description: Each item must carry its saleId. Requires sale:update.
 *     tags: [Billing - Sales]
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
 *                     - $ref: '#/components/schemas/UpdateSaleRequest'
 *                     - type: object
 *                       required: [saleId]
 *                       properties:
 *                         saleId: { type: string }
 *     responses:
 *       200:
 *         description: Sales updated
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 *       404: { $ref: '#/components/responses/NotFoundError' }
 *   delete:
 *     summary: Bulk permanent delete
 *     operationId: deleteSales
 *     description: Restricted (§15.5). Requires sale:delete.
 *     tags: [Billing - Sales]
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
 * /api/v1/sales/bulk/archive:
 *   patch:
 *     summary: Bulk archive sales
 *     operationId: archiveSales
 *     description: Requires sale:archive.
 *     tags: [Billing - Sales]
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
 *         description: Sales archived
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

/**
 * @swagger
 * /api/v1/sales/bulk/restore:
 *   patch:
 *     summary: Bulk restore sales
 *     operationId: restoreSales
 *     description: Requires sale:restore.
 *     tags: [Billing - Sales]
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
 *         description: Sales restored
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ResponseEnvelope'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/Sale' }
 *       400: { $ref: '#/components/responses/ValidationError' }
 *       401: { $ref: '#/components/responses/AuthenticationError' }
 *       403: { $ref: '#/components/responses/AuthorizationError' }
 */

// This file exists only to carry @swagger annotations; swagger-jsdoc reads
// them from the comments above. It is derived from the module spec.
module.exports = {};
