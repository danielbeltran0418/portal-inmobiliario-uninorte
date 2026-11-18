import { defineConfig } from 'vitest/config'
import tsconfigPaths from 'vite-tsconfig-paths'

// Integración con RabbitMQ real (npm run infra:arriba). Va aparte de test:unit y
// test:rls porque necesita el broker y que los workers NO estén corriendo.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: 'node',
    include: ['tests/colas/**/*.test.ts'],
    testTimeout: 30000,
    fileParallelism: false,
  },
})
