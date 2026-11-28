import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { manage } from './helpers'

test('shared layouts remain usable across cabinet screens and the public coupon', async ({
  page,
  context,
  baseURL,
}, info) => {
  const login = `design-${randomBytes(8).toString('hex')}`
  const password = randomBytes(12).toString('base64url')
  manage(
    [
      'create-user',
      '--login',
      login,
      '--name',
      'Демо специалист',
      '--password-stdin',
    ],
    password,
  )
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Вход в кабинет' }),
  ).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(
    page.getByRole('link', { name: 'Перейти к содержимому' }),
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('main')).toBeFocused()
  await page.getByLabel('Логин', { exact: true }).focus()
  await page.screenshot({ path: info.outputPath('login.png'), fullPage: true })
  await page.getByLabel('Логин', { exact: true }).fill(login)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Первый купон — начало рекомендации' }),
  ).toBeVisible()
  const emptyBox = await page.locator('.workspace-empty:visible').boundingBox()
  expect(emptyBox?.width).toBeGreaterThan(250)
  await page.screenshot({
    path: info.outputPath('coupons-empty.png'),
    fullPage: true,
  })

  const session = await (await context.request.get('/api/auth/session')).json()
  const headers = {
    Origin: new URL(baseURL!).origin,
    'X-CSRF-Token': session.csrf_token,
  }
  const terms = {
    discount_type: 'percent',
    value: '15',
    total_limit: 10,
    per_client_limit: 1,
    first_visit_only: true,
    expires_on: null,
    restrictions:
      'На консультацию и повторный подбор. Полные условия остаются видимыми на любом экране.',
  }
  const templateResponse = await context.request.post(
    '/api/coupons/templates',
    {
      headers: { ...headers, 'Idempotency-Key': randomUUID() },
      data: { ...terms, name: 'Для близких', archived: false },
    },
  )
  expect(templateResponse.status()).toBe(201)
  const couponResponse = await context.request.post('/api/coupons', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: terms,
  })
  expect(couponResponse.status()).toBe(201)
  const coupon = await couponResponse.json()
  const clientResponse = await context.request.post('/api/clients', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: {
      name: 'Демо клиент с длинным именем для проверки переноса',
      phone: '',
    },
  })
  expect(clientResponse.status()).toBe(201)

  // Search and section changes must leave each layout usable, not merely styled.
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    for (const section of [
      'Применить',
      'Купоны',
      'Шаблоны',
      'Клиенты',
      'Статистика',
    ]) {
      await page.getByRole('button', { name: section, exact: true }).click()
      await expect(
        page.getByRole('button', { name: section, exact: true }),
      ).toHaveAttribute('aria-pressed', 'true')
      if (section === 'Купоны') {
        await page.getByLabel('Номер купона', { exact: true }).fill(coupon.code)
        await page.getByRole('button', { name: 'Найти', exact: true }).click()
        await expect(
          page.getByRole('button', { name: new RegExp(`№ ${coupon.code}`) }),
        ).toBeVisible()
      } else if (section === 'Шаблоны') {
        await expect(
          page.getByRole('heading', { name: 'Для близких', exact: true }),
        ).toBeVisible()
      } else if (section === 'Клиенты') {
        await expect(
          page.getByRole('button', { name: /Демо клиент с длинным именем/ }),
        ).toBeVisible()
      } else if (section === 'Статистика') {
        await expect(page.locator('.statistic-value')).toHaveCount(6)
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      const controls = await page
        .locator('main .primary:visible, main .secondary:visible')
        .evaluateAll((elements) =>
          elements.map((element) => ({
            height: element.getBoundingClientRect().height,
            width: element.getBoundingClientRect().width,
          })),
        )
      for (const control of controls) {
        expect(control.height).toBeGreaterThanOrEqual(48)
        expect(control.width).toBeGreaterThanOrEqual(44)
      }
      if (width === 320 || width === 1440) {
        await page.screenshot({
          path: info.outputPath(`${section}-${width}.png`),
          fullPage: true,
          animations: 'disabled',
        })
      }
    }
  }
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.getByRole('button', { name: 'Выдать купон', exact: true }).click()
  await expect(page.getByLabel('Скидка, %', { exact: true })).toBeVisible()
  await page.getByLabel('Скидка, %', { exact: true }).fill('18')
  await page.screenshot({
    path: info.outputPath('issue-form.png'),
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Шаблоны', exact: true }).click()
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await expect(page.getByLabel('Скидка, %', { exact: true })).toHaveValue('18')

  await page.goto(`/c/${coupon.id}`)
  await expect(
    page.getByRole('heading', { name: `Купон № ${coupon.code}` }),
  ).toBeVisible()
  await expect(
    page.getByText(terms.restrictions, { exact: true }),
  ).toBeVisible()
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    await page.screenshot({
      path: info.outputPath(`public-${width}.png`),
      fullPage: true,
    })
  }
  await page.emulateMedia({ media: 'print' })
  await expect(
    page.getByText(terms.restrictions, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Сохранить купон', exact: true }),
  ).toBeHidden()
})
