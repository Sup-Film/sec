const FILL = 'A1b2C3d4E5f6G7h8J9k0'

export const fake = (prefix: string, length: number): string =>
  prefix + FILL.repeat(Math.ceil(length / FILL.length)).slice(0, length)

export const OPENAI = fake('sk-proj-', 40)
export const ANTHROPIC = fake('sk-ant-', 60)
export const GITHUB = fake('ghp_', 36)
export const AWS_ID = 'AKIA' + 'ABCD1234EFGH5678'
export const DB_PASSWORD = 'Xk9mQ2pLw4Zt'
