/**
 * API Institutions Module - Financial Institution Operations
 *
 * Handles all institution-related API operations:
 * - CRUD operations for financial institutions (banks, credit unions, etc.)
 * - Institution listings and details
 */

import {
  institutionDeletedResponseSchema,
  institutionListResponseSchema,
  institutionLogoResponseSchema,
  institutionResponseSchema,
  type InstitutionDeletedResponse,
  type institutionWriteSchema,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPost, apiPostFormData, apiPut } from './base';
import type { Institution, RequestBody } from './types';
import { parseAnswer } from './parseAnswer';

/**
 * POST /api/institutions and PUT /api/institutions/:uuid body (`institutionWriteSchema`): the
 * name, and notes as text or null for none. A PUT replaces the institution.
 */
export type InstitutionWriteBody = RequestBody<typeof institutionWriteSchema>;

/**
 * Get all financial institutions
 *
 * @returns Array of institutions, each with its account count
 */
export const getInstitutions = async (): Promise<Institution[]> =>
  parseAnswer(institutionListResponseSchema, await apiGet<unknown>('/institutions'), 'institutions');

/**
 * Get a single institution by UUID
 *
 * @param uuid - Institution UUID
 * @returns Institution details
 */
export const getInstitution = async (uuid: string): Promise<Institution> =>
  parseAnswer(institutionResponseSchema, await apiGet<unknown>(`/institutions/${uuid}`), 'institution');

/**
 * Create a new financial institution
 *
 * @param institutionData - Institution data (name and optional notes)
 * @returns Created institution
 */
export const createInstitution = async (institutionData: InstitutionWriteBody): Promise<Institution> =>
  parseAnswer(institutionResponseSchema, await apiPost<unknown>('/institutions', institutionData), 'institution');

/**
 * Update an existing financial institution
 *
 * @param uuid - Institution UUID
 * @param institutionData - The whole institution (a PUT replaces it): notes that are none are null
 * @returns Updated institution
 */
export const updateInstitution = async (uuid: string, institutionData: InstitutionWriteBody): Promise<Institution> =>
  parseAnswer(institutionResponseSchema, await apiPut<unknown>(`/institutions/${uuid}`, institutionData), 'institution');

/**
 * Delete a financial institution
 *
 * @param uuid - Institution UUID
 * @returns Deletion confirmation with deleted institution details
 */
export const deleteInstitution = async (uuid: string): Promise<InstitutionDeletedResponse> =>
  parseAnswer(institutionDeletedResponseSchema, await apiDelete<unknown>(`/institutions/${uuid}`), 'deleted institution');

/**
 * Give an institution a logo, replacing any it had (multipart, field `logo`). The server takes
 * its type from its bytes (JPEG, PNG, GIF or WebP, up to 5 MB) and strips its metadata.
 *
 * @returns The institution, with its new logo
 */
export const uploadInstitutionLogo = async (uuid: string, logo: File): Promise<Institution> => {
  const formData = new FormData();
  formData.append('logo', logo);
  // The FormData helper sends the X-CSRF-Token header (and leaves Content-Type to the browser).
  return parseAnswer(institutionLogoResponseSchema, await apiPostFormData<unknown>(`/institutions/${encodeURIComponent(uuid)}/logo`, formData), 'institution logo');
};

/**
 * Take an institution's logo off it.
 *
 * @returns The institution, without a logo
 */
export const deleteInstitutionLogo = async (uuid: string): Promise<Institution> =>
  parseAnswer(institutionLogoResponseSchema, await apiDelete<unknown>(`/institutions/${encodeURIComponent(uuid)}/logo`), 'institution logo removed');
