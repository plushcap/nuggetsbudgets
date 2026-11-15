import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: true,
    // The pages' tests click through them with userEvent, a few seconds each on a busy
    // machine: Vitest's default 5 s timed some out under load. One limit
    // for every test, instead of one per slow test or describe.
    testTimeout: 15_000,
    coverage: {
      provider: 'v8',
      // json-summary: coverage/coverage-summary.json, which CI uploads with the lcov report.
      reporter: ['text-summary', 'json-summary', 'lcov', 'html'],
      // Keep the reports when a test fails too, so CI's summary and upload have them; Vitest
      // deletes them after a failed run otherwise.
      reportOnFailure: true,
      // Every source file counts, imported by a test or not: without `include`,
      // Vitest measures only the files the tests load, which overstated coverage.
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.d.ts',
        '**/*.{test,spec}.{ts,tsx}',
        '**/__tests__/**',
        '**/__mocks__/**',
        '**/mockData/**',
        // Test helpers, not the app.
        'src/test/**',
      ],
      // Floors, so coverage can't drop unnoticed: about two points under what the
      // suite measured over every source file when they were set (2026-11-15, with the
      // redesigned pages and their tests: statements 86.38%, branches 82.07%, functions
      // 82.62%, lines 87.47%). `npm run test:coverage` (CI) fails below them. Raise them as
      // coverage grows; lowering one is a decision to make in review, not a way to get a
      // change through.
      thresholds: {
        statements: 84,
        branches: 80,
        functions: 80,
        lines: 85,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
});
