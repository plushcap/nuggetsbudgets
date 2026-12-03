/**
 * API Categories Module - Transaction Category Operations
 *
 * Handles all category-related API operations:
 * - CRUD operations for transaction categories
 * - Category management for organizing transactions
 */

import { categoryListResponseSchema, categoryResponseSchema, type categoryWriteSchema } from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPut } from './base';
import type { Category, RequestBody } from './types';
import { parseAnswer } from './parseAnswer';

/**
 * POST /api/categories and PUT /api/categories/:uuid body (`categoryWriteSchema`): name and
 * icon, a description or notes as text, or null for none, and `parent_uuid`, the top-level
 * category it goes under (null: the top level). A PUT replaces the category, so the edit sends
 * every field, a cleared one as null; a PUT without `parent_uuid` leaves it where it is.
 */
export type CategoryWriteBody = RequestBody<typeof categoryWriteSchema>;

/**
 * Get all transaction categories
 *
 * @returns Array of categories
 */
export const getCategories = async (): Promise<Category[]> =>
  parseAnswer(categoryListResponseSchema, await apiGet<unknown>('/categories'), 'categories');

/**
 * Create a new transaction category
 *
 * @param data - The category
 * @returns Created category
 */
export const createCategory = async (data: CategoryWriteBody): Promise<Category> =>
  parseAnswer(categoryResponseSchema, await apiPost<unknown>('/categories', data), 'category');

/**
 * Update an existing transaction category
 *
 * @param uuid - Category UUID
 * @param data - The whole category (a PUT replaces it)
 * @returns Updated category
 */
export const updateCategory = async (uuid: string, data: CategoryWriteBody): Promise<Category> =>
  parseAnswer(categoryResponseSchema, await apiPut<unknown>(`/categories/${uuid}`, data), 'category');

/**
 * Delete a transaction category (204, no body).
 *
 * @param uuid - Category UUID
 * @param moveTo - Where its budget items go, in the same request: another category's uuid, or
 *   `'none'` for no category. Left out, a category budget items are in is refused (409).
 */
export const deleteCategory = async (uuid: string, moveTo?: string): Promise<void> => {
  const query = moveTo === undefined ? '' : `?${new URLSearchParams({ move_to: moveTo }).toString()}`;
  await apiDelete<void>(`/categories/${encodeURIComponent(uuid)}${query}`, { answer: 'none' });
};
