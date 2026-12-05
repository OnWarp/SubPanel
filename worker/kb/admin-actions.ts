import { z } from 'zod'
import { countContentAudience } from '../accounts/permissions.js'
import { requireInBatch } from '../plans/service.js'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { activePlanGuard, planAudit, requireGlobalScope, runIdempotent } from '../plans/admin-runtime.js'
import { createArticleSchema, createCategorySchema, updateArticleSchema, updateCategorySchema } from './schema.js'
import {
  createKbArticle, createKbCategory, deleteKbArticle, deleteKbCategory, KbError, listAdminArticles,
  listKbCategories, readAdminArticle, updateKbArticle, updateKbCategory,
} from './service.js'
import { getCategoryById, type KbTransaction } from './repository.js'

const id = z.number().int().positive()
const timestamp = z.string()
const key = z.string().min(1).max(128)
const category = z.strictObject({ id, name: z.string(), sort: z.number(), createdAt: timestamp })
const summary = z.strictObject({
  id, categoryId: id, categoryName: z.string(), title: z.string(), published: z.boolean(),
  sort: z.number(), createdAt: timestamp, updatedAt: timestamp,
})
const article = summary.extend({ content: z.string() })
const categoryResult = z.strictObject({ category })
const articleResult = z.strictObject({ article })
const ok = z.strictObject({ ok: z.boolean() })

async function run<T>(context: ActionContext, operation: () => Promise<T>) {
  requireGlobalScope(context.userScope)
  try {
    return await operation()
  } catch (error) {
    if (error instanceof KbError) throw apiError(error.status, error.code, error.message)
    throw error
  }
}

function change(context: ActionContext, action: string, target: number | null, conditional = true): KbTransaction {
  return {
    before: activePlanGuard(context),
    after: [auditStatement(context.env.DB, context.principal.id, action, 'knowledge_base',
      target === null ? null : String(target), planAudit(context), undefined, conditional)],
  }
}

function createTransaction(context: ActionContext, action: string, key: string, claim: D1PreparedStatement[]): KbTransaction {
  const mutation = change(context, action, null, false)
  return {
    before: [...mutation.before ?? [], ...claim],
    after: [
      ...(context.grantId ? [context.env.DB.prepare(`UPDATE mcp_idempotency
        SET result=json_object('pending',json('true'),'planId',CAST(last_insert_rowid() AS TEXT))
        WHERE grant_id=? AND action_id=? AND request_key=?`).bind(context.grantId, action, key)] : []),
      ...mutation.after ?? [],
    ],
  }
}

export const categoriesList = defineAdminAction({
  id: 'kb_categories_list', title: '查看知识库分类', description: '读取知识库分类及排序',
  permission: 'content.kb.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: z.strictObject({ categories: z.array(category) }),
  handler: context => run(context, async () => ({ categories: await listKbCategories(context.env) })),
})

export const categoriesCreate = defineAdminAction({
  id: 'kb_categories_create', title: '创建知识库分类', description: '创建知识库分类，支持幂等重试',
  permission: 'content.kb.write', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject({ ...createCategorySchema.shape, key }), output: categoryResult,
  handler: (context, { key, ...input }) => run(context, () =>
    runIdempotent(context, 'kb_categories_create', key, input, categoryResult, async insert => ({
      category: await createKbCategory(context.env, input, createTransaction(context, 'kb_categories_create', key, insert({ pending: true }))),
    }), async claim => {
      const category = await getCategoryById(context.env.DB, Number(claim.planId))
      if (!category) throw apiError(404, 'KB_CATEGORY_NOT_FOUND', '知识库分类不存在')
      return { category }
    })),
})

export const categoriesUpdate = defineAdminAction({
  id: 'kb_categories_update', title: '修改知识库分类', description: '改变分类名称或排序',
  permission: 'content.kb.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ ...updateCategorySchema.shape, id }).refine(({ name, sort }) => name !== undefined || sort !== undefined),
  output: categoryResult,
  handler: (context, { id, ...input }) => run(context, async () => ({
    category: await updateKbCategory(context.env, id, input, change(context, 'kb_categories_update', id)),
  })),
})

export const categoriesDelete = defineAdminAction({
  id: 'kb_categories_delete', title: '删除空知识库分类', description: '删除没有文章的知识库分类',
  permission: 'content.kb.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ id }), output: ok,
  handler: (context, { id }) => run(context, async () => {
    await deleteKbCategory(context.env, id, change(context, 'kb_categories_delete', id))
    return { ok: true }
  }),
})

export const articlesList = defineAdminAction({
  id: 'kb_articles_list', title: '查看知识库文章列表', description: '按分类与发布状态分页读取文章摘要',
  permission: 'content.kb.read', risk: 'read', retry: 'safe',
  input: z.strictObject({
    categoryId: id.nullable().default(null), published: z.boolean().nullable().default(null),
    page: z.number().int().positive().default(1), pageSize: z.number().int().min(1).max(100).default(20),
  }),
  output: z.strictObject({ articles: z.array(summary), total: z.number(), page: z.number(), pageSize: z.number() }),
  handler: (context, { page, pageSize, ...filters }) => run(context, async () => ({
    ...await listAdminArticles(context.env, filters, page, pageSize), page, pageSize,
  })),
})

export const articlesDetail = defineAdminAction({
  id: 'kb_articles_detail', title: '读取知识库文章', description: '读取指定文章内容及发布状态',
  permission: 'content.kb.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ id }), output: articleResult,
  handler: (context, { id }) => run(context, async () => ({ article: await readAdminArticle(context.env, id) })),
})

export const articlesCreate = defineAdminAction({
  id: 'kb_articles_create', title: '创建知识库草稿', description: '创建文章草稿，支持幂等重试。使用更新操作单独发布。',
  permission: 'content.kb.write', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject({ ...createArticleSchema.shape, key }), output: articleResult,
  handler: (context, { key, ...input }) => run(context, () => {
    if (context.grantId && input.published) throw apiError(400, 'VALIDATION_FAILED', '请先创建草稿，再发布')
    return runIdempotent(context, 'kb_articles_create', key, input, articleResult, async insert => ({
      article: await createKbArticle(context.env, input, createTransaction(context, 'kb_articles_create', key, insert({ pending: true }))),
    }), async claim => ({ article: await readAdminArticle(context.env, Number(claim.planId)) }))
  }),
})

export const articlesUpdate = defineAdminAction({
  id: 'kb_articles_update', title: '编辑或发布知识库文章',
  description: '编辑草稿或单独发布。使用 previewOnly 查看变更前后的受众人数和版本。',
  permission: 'content.kb.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ ...updateArticleSchema.shape, id, previewOnly: z.boolean().optional(), expectedVersion: z.string().optional() }),
  output: z.strictObject({
    article: article.optional(),
    preview: z.strictObject({ version: z.string(), before: z.number(), after: z.number() }).optional(),
  }),
  handler: (context, { id, previewOnly, expectedVersion, ...input }) => run(context, async () => {
    const current = await readAdminArticle(context.env, id)
    if (previewOnly) {
      const total = await countContentAudience(context.env.DB, 'knowledge.read')
      return { preview: { version: current.updatedAt, before: current.published ? total : 0, after: (input.published ?? current.published) ? total : 0 } }
    }
    const fields = Object.keys(input)
    if (!fields.length) throw apiError(400, 'VALIDATION_FAILED', '至少需要一个字段')
    if (context.grantId && (current.published || input.published !== undefined)) {
      if (fields.length !== 1 || input.published === undefined || !expectedVersion) {
        throw apiError(400, 'VALIDATION_FAILED', '请用预览版本单独提交发布或撤回')
      }
    }
    return { article: await updateKbArticle(context.env, id, input, change(context, 'kb_articles_update', id),
      context.grantId ? expectedVersion ?? current.updatedAt : undefined) }
  }),
})

export const articlesDelete = defineAdminAction({
  id: 'kb_articles_delete', title: '删除知识库草稿', description: '删除文章草稿。已发布文章须先撤回。',
  permission: 'content.kb.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ id }), output: ok,
  handler: (context, { id }) => run(context, async () => {
    const tx = change(context, 'kb_articles_delete', id)
    if (context.grantId) {
      const current = await readAdminArticle(context.env, id)
      if (current.published) throw apiError(409, 'VERSION_CONFLICT', '请先撤回文章')
      tx.before!.push(requireInBatch(context.env.DB, 'EXISTS (SELECT 1 FROM kb_articles WHERE id=? AND published=0)', id))
    }
    await deleteKbArticle(context.env, id, tx)
    return { ok: true }
  }),
})
