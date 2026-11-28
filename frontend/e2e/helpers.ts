import { execFileSync } from 'node:child_process'
import { expect, type Locator, type Page } from '@playwright/test'

export async function startNewUse(form: Locator, name: string) {
  await form
    .getByRole('button', { name: 'Новое применение купона', exact: true })
    .click()
  await form.getByLabel('Найти получателя скидки', { exact: true }).fill(name)
  await form
    .getByRole('button', { name: `Выбрать: ${name}`, exact: true })
    .click()
}

export async function openRedemptionFromCoupon(page: Page) {
  await page
    .getByRole('button', { name: 'Применить этот купон', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Условия купона', exact: true }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: 'Выбрать получателя', exact: true })
    .click()
  return page.getByRole('region', {
    name: 'Получатель и подтверждения',
    exact: true,
  })
}

export function manage(args: string[], input = '') {
  if (process.env.E2E_MANAGE_BIN) {
    execFileSync(process.env.E2E_MANAGE_BIN, args, {
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } else {
    execFileSync(
      'docker',
      ['compose', 'exec', '-T', 'api', 'manage', ...args],
      {
        cwd: '..',
        input,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
  }
}
