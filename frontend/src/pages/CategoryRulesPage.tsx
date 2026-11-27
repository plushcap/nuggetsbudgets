import React from 'react';
import { Route, Routes } from 'react-router-dom';
import NotFoundPage from './NotFoundPage';
import TagRuleEditorPage from './TagRuleEditorPage';
import { RulesList } from './TagRulesPage';

/**
 * Settings → Category rules (`/settings/category-rules/*`): the tag rules that give a
 * transaction its category, in their order (the first that matches gives it), a new one
 * (`…/add`, which may start from a row: `?budget_item=`, `?merchant=`) and one rule's editor
 * (`…/:uuid/edit`), the tag rule editor with a category in place of the tag.
 */
const CategoryRulesPage: React.FC = () => (
  <Routes>
    <Route index element={<RulesList kind="category" />} />
    <Route path="add" element={<TagRuleEditorPage kind="category" />} />
    <Route path=":uuid/edit" element={<TagRuleEditorPage kind="category" />} />
    <Route path="*" element={<NotFoundPage />} />
  </Routes>
);

export default CategoryRulesPage;
