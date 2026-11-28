import { randomBytes } from 'node:crypto'
import { expect, test, type Page, type BrowserContext } from '@playwright/test'
import { manage, openRedemptionFromCoupon, startNewUse } from './helpers'
async function setup(
  page: Page,
  context: BrowserContext,
  baseURL: string,
  firstVisitOnly: boolean,
  total: number | null,
) {
  const login = `usage-${randomBytes(8).toString('hex')}`,
    password = randomBytes(12).toString('base64url')
  manage(
    [
      'create-user',
      '--login',
      login,
      '--name',
      'Тестовый специалист',
      '--password-stdin',
    ],
    password,
  )
  await page.goto('/')
  await page.getByLabel('Логин', { exact: true }).fill(login)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.getByRole('button', { name: 'Клиенты', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Карточки клиентов' }),
  ).toBeVisible()
  const session = await (await context.request.get('/api/auth/session')).json()
  const headers = {
    Origin: new URL(baseURL).origin,
    'X-CSRF-Token': session.csrf_token,
  }
  const client = await (
    await context.request.post('/api/clients', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: { name: 'Получатель Тестовый' },
    })
  ).json()
  const coupon = await (
    await context.request.post('/api/coupons', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        discount_type: 'percent',
        value: '12.50',
        total_limit: total,
        per_client_limit: 1,
        first_visit_only: firstVisitOnly,
        restrictions: 'Тестовые условия для ручной проверки',
      },
    })
  ).json()
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.getByLabel('Номер купона', { exact: true }).fill(coupon.code)
  await page.getByRole('button', { name: 'Найти', exact: true }).click()
  await page
    .getByRole('button', { name: new RegExp(`№ ${coupon.code}.*Открыть`) })
    .click()
  const form = await openRedemptionFromCoupon(page)
  await form
    .getByLabel('Найти получателя скидки', { exact: true })
    .fill('Получатель Тестовый')
  await form
    .getByRole('button', { name: 'Выбрать: Получатель Тестовый', exact: true })
    .click()
  return { client, coupon, headers, form }
}
const single = 'Подтверждаю: на этот фактический прием применяется один купон'
const first =
  'Подтверждаю: это первое посещение этого специалиста с учетом прежних приемов'
test('validates the complete coupon number before searching', async ({
  page,
}) => {
  const login = `lookup-${randomBytes(8).toString('hex')}`
  const password = randomBytes(12).toString('base64url')
  manage(
    [
      'create-user',
      '--login',
      login,
      '--name',
      'Тестовый специалист',
      '--password-stdin',
    ],
    password,
  )
  await page.goto('/')
  await page.getByLabel('Логин', { exact: true }).fill(login)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.getByRole('button', { name: 'Применить', exact: true }).click()

  const input = page.getByLabel('Номер купона для применения')
  const submit = page.getByRole('button', { name: 'Проверить купон' })
  await expect(input).toHaveAccessibleDescription(/От 1 до 6 цифр/)
  const searches: string[] = []
  await page.route('**/api/coupons/search', async (route) => {
    searches.push(route.request().postDataJSON().code)
    await route.fulfill({ json: { items: [] } })
  })

  for (const invalid of [
    '',
    ' - ',
    '1234567',
    '12a34',
    '１２',
    '12\t34',
    '1'.padEnd(21, '-'),
  ]) {
    await input.fill(invalid)
    await expect(input).toHaveValue(invalid)
    await submit.click()
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveAccessibleDescription(
      /От 1 до 6 цифр.*Введите от 1 до 6 цифр/,
    )
    await expect(page.locator('#redeem-code-error')).toContainText(
      'Введите от 1 до 6 цифр',
    )
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: 'Применить купон' }),
    ).toBeVisible()
    expect(searches).toEqual([])
  }

  for (const valid of ['1', ' 12-34 56 ', '1'.padEnd(20, '-')]) {
    await input.fill(valid)
    await expect(input).not.toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveAccessibleDescription(/От 1 до 6 цифр/)
    await expect(page.locator('#redeem-code-error')).toHaveCount(0)
    await submit.click()
    await expect(
      page.getByRole('heading', { name: 'Купон не найден' }),
    ).toBeVisible()
    expect(searches.at(-1)).toBe(valid)
    await page.getByRole('button', { name: 'Проверить другой номер' }).click()
  }
  expect(searches).toHaveLength(3)
})
test('number errors are separate from network and link errors', async ({
  page,
}) => {
  const login = `lookup-errors-${randomBytes(8).toString('hex')}`
  const password = randomBytes(12).toString('base64url')
  manage(
    [
      'create-user',
      '--login',
      login,
      '--name',
      'Тестовый специалист',
      '--password-stdin',
    ],
    password,
  )
  await page.goto('/')
  await page.getByLabel('Логин', { exact: true }).fill(login)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.getByRole('button', { name: 'Применить', exact: true }).click()
  const input = page.getByLabel('Номер купона для применения')
  const submit = page.getByRole('button', { name: 'Проверить купон' })
  await page.route('**/api/coupons/search', (route) => route.abort('failed'))
  await input.fill('1')
  await submit.click()
  const alert = page.getByRole('alert')
  await expect(alert).toBeVisible()
  await expect(input).not.toHaveAttribute('aria-invalid', 'true')
  await input.fill('bad')
  await submit.click()
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await expect(alert).toBeVisible()
  await input.fill('2')
  await expect(input).not.toHaveAttribute('aria-invalid', 'true')
  await expect(alert).toBeVisible()
  await input.fill('bad')
  await submit.click()
  await page.getByText('Проверить по ссылке на купон').click()
  await expect(input).not.toHaveAttribute('aria-invalid', 'true')
  await expect(page.locator('#redeem-code-error')).toHaveCount(0)
  await page
    .getByLabel('Публичная ссылка на купон')
    .fill('https://example.com/c/invalid')
  await page.getByRole('button', { name: 'Проверить ссылку' }).click()
  await expect(alert).toContainText('Вставьте полную ссылку')
  await input.fill('3')
  await expect(alert).toContainText('Вставьте полную ссылку')
  await expect(input).not.toHaveAttribute('aria-invalid', 'true')
})
test('formatted lookup reaches the server and failed opening of another coupon returns to input', async ({
  page,
  context,
  baseURL,
}) => {
  const { coupon, headers } = await setup(page, context, baseURL!, false, null)
  await page.getByRole('button', { name: '← Назад к условиям' }).click()
  await page.getByRole('button', { name: '← Изменить номер купона' }).click()
  await page.getByLabel('Номер купона для применения').fill('bad')
  await page.getByRole('button', { name: 'Проверить купон' }).click()
  await expect(page.getByLabel('Номер купона для применения')).toHaveAttribute(
    'aria-invalid',
    'true',
  )
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.getByRole('button', { name: 'Применить этот купон' }).click()
  await expect(
    page.getByLabel('Номер купона для применения'),
  ).not.toHaveAttribute('aria-invalid', 'true')
  const formatted = ` ${coupon.code.slice(0, 3)}-${coupon.code.slice(3)} `
  await page.getByLabel('Номер купона для применения').fill(formatted)
  const search = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/coupons/search') &&
      response.request().postDataJSON().code === formatted,
  )
  await page.getByRole('button', { name: 'Проверить купон' }).click()
  expect((await search).status()).toBe(200)
  await expect(
    page.getByRole('heading', { name: new RegExp(`Купон № ${coupon.code}`) }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Выбрать получателя' }).click()

  const response = await context.request.post('/api/coupons', {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      discount_type: 'percent',
      value: '15',
      total_limit: null,
      per_client_limit: 1,
      first_visit_only: false,
    },
  })
  expect(response.status()).toBe(201)
  const other = await response.json()
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.getByRole('button', { name: '← Назад к купонам' }).click()
  await page.getByLabel('Номер купона', { exact: true }).fill(other.code)
  await page.getByRole('button', { name: 'Найти', exact: true }).click()
  await page
    .getByRole('button', { name: new RegExp(`№ ${other.code}.*Открыть`) })
    .click()
  let attempts = 0
  await page.route('**/api/coupons/search', async (route) => {
    attempts++
    await route.abort('failed')
  })
  await page.getByRole('button', { name: 'Применить этот купон' }).click()
  await expect(
    page.getByRole('heading', { name: 'Применить купон' }),
  ).toBeVisible()
  await expect(page.getByLabel('Номер купона для применения')).toHaveValue(
    other.code,
  )
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Получатель и подтверждение' }),
  ).not.toBeVisible()
  expect(attempts).toBe(1)
})
test('confirm manually, apply, cancel, replace and retain client/coupon audit after revocation', async ({
  page,
  context,
  baseURL,
}) => {
  const { client, coupon, headers, form } = await setup(
    page,
    context,
    baseURL!,
    true,
    1,
  )
  await expect(form.getByLabel(single, { exact: true })).not.toBeChecked()
  await expect(form.getByLabel(first, { exact: true })).not.toBeChecked()
  await form.getByLabel(single, { exact: true }).check()
  await form
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  const empty = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { client_id: client.id },
    })
  ).json()
  expect(empty.items).toHaveLength(0)
  await form.getByLabel(first, { exact: true }).check()
  await form
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  await expect(
    form.getByText('Использование подтверждено.', { exact: true }),
  ).toBeVisible()
  await expect(
    form.getByRole('button', {
      name: 'Подтвердить использование',
      exact: true,
    }),
  ).not.toBeVisible()
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.getByRole('button', { name: 'История', exact: true }).click()
  const history = page.getByRole('region', {
    name: 'История этого купона',
    exact: true,
  })
  await expect(
    history.getByText('Получатель Тестовый', { exact: false }),
  ).toBeVisible()
  await history
    .getByRole('button', { name: 'Отменить использование', exact: true })
    .click()
  await history
    .getByLabel('Причина отмены использования', { exact: true })
    .fill('Ошибочный выбор: тест')
  await history
    .getByRole('button', { name: 'Подтвердить отмену', exact: true })
    .click()
  await page.getByRole('button', { name: 'Применить', exact: true }).click()
  await startNewUse(form, 'Получатель Тестовый')
  await expect(
    form.getByRole('button', {
      name: 'Подтвердить использование',
      exact: true,
    }),
  ).toBeEnabled()
  await expect(form.getByLabel(first, { exact: true })).not.toBeChecked()
  await form.getByLabel(single, { exact: true }).check()
  await form.getByLabel(first, { exact: true }).check()
  await form
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  await expect(
    form.getByText('Использование подтверждено.', { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.getByRole('button', { name: 'История', exact: true }).click()
  await page.locator('.coupon-revoke > summary').click()
  await page
    .getByLabel('Причина отзыва', { exact: true })
    .fill('Отзыв после использования: тест')
  await page
    .getByLabel('Понимаю, что отзыв окончательный', { exact: true })
    .check()
  await page
    .getByRole('button', { name: 'Отозвать купон', exact: true })
    .click()
  await expect(
    page.getByText('Купон окончательно отозван.', { exact: true }),
  ).toBeVisible()
  await history
    .getByRole('button', { name: 'Отменить использование', exact: true })
    .click()
  await history
    .getByLabel('Причина отмены использования', { exact: true })
    .fill('Отмена после отзыва: тест')
  await history
    .getByRole('button', { name: 'Подтвердить отмену', exact: true })
    .click()
  await expect(
    history.getByRole('button', {
      name: 'Отменить использование',
      exact: true,
    }),
  ).toHaveCount(0)
  await expect(history.getByText('Отменено', { exact: true })).toHaveCount(2)
  const detail = await (
    await context.request.get(`/api/coupons/${coupon.id}`)
  ).json()
  expect(detail.coupon.status).toBe('revoked')
  expect(detail.coupon.used_count).toBe(0)
  const audit = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { client_id: client.id },
    })
  ).json()
  expect(audit.items).toHaveLength(2)
  expect(
    audit.items.every(
      (u: {
        canceled_at: string
        first_visit_confirmed: boolean
        value: string
      }) => u.canceled_at && u.first_visit_confirmed && u.value === '12.50',
    ),
  ).toBe(true)
  await page.getByRole('button', { name: 'Клиенты', exact: true }).click()
  await page
    .getByRole('button', { name: /Получатель Тестовый.*Открыть/ })
    .click()
  const clientHistory = page.getByRole('region', {
    name: 'Использования купонов клиента',
    exact: true,
  })
  await expect(
    clientHistory.getByText('Отменено', { exact: true }),
  ).toHaveCount(2)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
})
test('lost redemption response can be retried after cancellation without resurrection', async ({
  page,
  context,
  baseURL,
}) => {
  const { client, coupon, headers, form } = await setup(
    page,
    context,
    baseURL!,
    false,
    null,
  )
  let firstRequest = true
  await page.route('**/api/redemptions', async (route) => {
    if (firstRequest) {
      firstRequest = false
      await route.fetch()
      await route.abort('failed')
    } else await route.continue()
  })
  await form.getByLabel(single, { exact: true }).check()
  await form
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  await expect(
    form.getByRole('button', { name: 'Повторить подтверждение', exact: true }),
  ).toBeVisible()
  const recorded = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { client_id: client.id },
    })
  ).json()
  expect(recorded.items).toHaveLength(1)
  const cancel = await context.request.post(
    `/api/redemptions/${recorded.items[0].id}/cancel`,
    { headers, data: { reason: 'Отмена перед повтором: тест' } },
  )
  expect(cancel.status()).toBe(200)
  await form
    .getByRole('button', { name: 'Повторить подтверждение', exact: true })
    .click()
  await expect(
    form.getByText(
      'Это использование уже отменено. Новая операция не создана.',
      { exact: true },
    ),
  ).toBeVisible()
  const history = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { coupon_id: coupon.id },
    })
  ).json()
  expect(history.items).toHaveLength(1)
  expect(history.items[0].canceled_at).not.toBeNull()
  const detail = await (
    await context.request.get(`/api/coupons/${coupon.id}`)
  ).json()
  expect(detail.coupon.used_count).toBe(0)
  await startNewUse(form, 'Получатель Тестовый')
  await form.getByLabel(single, { exact: true }).check()
  await form
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  await expect(
    form.getByText('Использование подтверждено.', { exact: true }),
  ).toBeVisible()
  const second = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { coupon_id: coupon.id },
    })
  ).json()
  expect(second.items).toHaveLength(2)
  expect(
    second.items.filter((u: { canceled_at: string | null }) => !u.canceled_at),
  ).toHaveLength(1)
})
