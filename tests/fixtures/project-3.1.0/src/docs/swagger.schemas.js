/**
 * @swagger
 * components:
 *   schemas:
 *     ResponseEnvelope:
 *       type: object
 *       required: [success]
 *       properties:
 *         success: { type: boolean, example: true }
 *         message: { type: string }
 *         data: { description: "Result payload (object, array, or scalar)." }
 *         meta:
 *           $ref: '#/components/schemas/PaginationMeta'
 *
 *     ErrorEnvelope:
 *       type: object
 *       required: [success, message, error]
 *       properties:
 *         success: { type: boolean, example: false }
 *         message: { type: string, example: "Operation failed" }
 *         error:
 *           type: object
 *           required: [code]
 *           properties:
 *             code:
 *               type: string
 *               example: "VALIDATION_ERROR"
 *             details:
 *               type: array
 *               items: { type: string }
 *
 *     Attachment:
 *       type: object
 *       properties:
 *         attachmentId: { type: string }
 *         originalName: { type: string, example: "disposal-certificate.pdf" }
 *         mimeType: { type: string, example: "application/pdf" }
 *         size: { type: integer, example: 184320 }
 *         url: { type: string }
 *         checksum: { type: string }
 *         uploadedAt: { type: string, format: date-time }
 *         uploadedBy: { $ref: '#/components/schemas/ActorSnapshot' }
 *
 *     PaginationMeta:
 *       type: object
 *       properties:
 *         page: { type: integer, example: 1 }
 *         limit: { type: integer, example: 25 }
 *         total: { type: integer, example: 137 }
 *         pages: { type: integer, example: 6 }
 *         hasNext: { type: boolean, example: true }
 *         hasPrev: { type: boolean, example: false }
 */

module.exports = {};
