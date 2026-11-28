import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { manage } from './helpers'

test('public links resolve the owned UUID without short-number fallback or external requests', async ({
  page,
  context,
  request,
  baseURL,
}, info) => {
  const origin = new URL(baseURL!).origin
  const accounts = ['link-owner', 'link-foreign'].map((prefix) => {
    const login = `${prefix}-${randomBytes(8).toString('hex')}`
    const password = randomBytes(12).toString('base64url')
    manage(
      [
        'create-user',
        '--login',
        login,
        '--name',
        'Специалист ссылки',
        '--password-stdin',
      ],
      password,
    )
    return { login, password }
  })
  const ownerSession = await context.request.post('/api/auth/login', {
    headers: { Origin: origin },
    data: accounts[0],
  })
  expect(ownerSession.status()).toBe(200)
  const owner = await ownerSession.json()
  const foreignSession = await request.post('/api/auth/login', {
    headers: { Origin: origin },
    data: accounts[1],
  })
  expect(foreignSession.status()).toBe(200)
  const foreign = await foreignSession.json()
  const ownResponse = await context.request.post('/api/coupons', {
    headers: {
      Origin: origin,
      'X-CSRF-Token': owner.csrf_token,
      'Idempotency-Key': randomUUID(),
    },
    data: {
      discount_type: 'percent',
      value: '17',
      restrictions: 'Условия именно этого купона',
    },
  })
  expect(ownResponse.status()).toBe(201)
  const own = await ownResponse.json()
  const foreignResponse = await request.post('/api/coupons', {
    headers: {
      Origin: origin,
      'X-CSRF-Token': foreign.csrf_token,
      'Idempotency-Key': randomUUID(),
    },
    data: { discount_type: 'percent', value: '29' },
  })
  expect(foreignResponse.status()).toBe(201)
  const other = await foreignResponse.json()
  await page.goto('/')
  await page.getByRole('button', { name: 'Применить', exact: true }).click()
  const workspace = page.getByRole('region', {
    name: 'Применение купона',
    exact: true,
  })
  await workspace
    .getByText('Проверить по ссылке на купон', { exact: true })
    .click()
  const link = workspace.getByLabel('Публичная ссылка на купон', {
    exact: true,
  })
  const check = workspace.getByRole('button', {
    name: 'Проверить ссылку',
    exact: true,
  })
  const reads: string[] = []
  const origins: string[] = []
  page.on('request', (req) => {
    if (req.url().includes('/api/coupons/'))
      reads.push(new URL(req.url()).pathname)
    origins.push(new URL(req.url()).origin)
  })
  await link.fill(`https://example.com/c/${own.id}`)
  await check.click()
  await expect(workspace.getByRole('alert')).toContainText(
    'ссылку на купон этого сервиса',
  )
  expect(reads).toEqual([])
  await link.fill(`${origin}/c/not-a-coupon`)
  await check.click()
  await expect(workspace.getByRole('alert')).toContainText(
    'ссылку на купон этого сервиса',
  )
  expect(reads).toEqual([])
  await link.fill(`${origin}/c/${other.id}`)
  await check.click()
  await expect(workspace.getByRole('alert')).toContainText(
    'не найден в вашем кабинете',
  )
  expect(reads).toEqual([`/api/coupons/${other.id}`])
  await expect(
    workspace.getByRole('button', { name: 'Выбрать получателя', exact: true }),
  ).not.toBeVisible()
  await link.fill(`${origin}/c/${own.id}?source=shared#coupon`)
  await page.screenshot({
    path: info.outputPath('lookup-by-link.png'),
    fullPage: true,
  })
  await check.click()
  await expect(
    workspace.getByRole('heading', { name: 'Условия купона', exact: true }),
  ).toBeFocused()
  await expect(
    workspace.getByRole('heading', {
      name: `Купон № ${own.code} · 17 %`,
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    workspace
      .locator('.coupon-summary')
      .getByText('Условия именно этого купона', { exact: true }),
  ).toBeVisible()
  expect(reads).toEqual([`/api/coupons/${other.id}`, `/api/coupons/${own.id}`])
  expect(origins.every((value) => value === origin)).toBe(true)
  const detail = await (
    await context.request.get(`/api/coupons/${own.id}`)
  ).json()
  expect(detail.coupon.used_count).toBe(0)
  expect(detail.events).toHaveLength(1)
  await page.setViewportSize({ width: 320, height: 800 })
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
})

test('first-visit coupons reject other coupon uses and recheck a stale preview', async ({
  page,
  context,
  baseURL,
}, info) => {
  const login = `first-history-${randomBytes(8).toString('hex')}`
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
  const origin = new URL(baseURL!).origin
  expect(
    (
      await context.request.post('/api/auth/login', {
        headers: { Origin: origin },
        data: { login, password },
      })
    ).status(),
  ).toBe(200)
  const session = await (await context.request.get('/api/auth/session')).json()
  const headers = { Origin: origin, 'X-CSRF-Token': session.csrf_token }
  const clientResponse = await context.request.post('/api/clients', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { name: 'Получатель с историей' },
  })
  expect(clientResponse.status()).toBe(201)
  const client = await clientResponse.json()
  const coupons = []
  for (const firstVisit of [false, true]) {
    const response = await context.request.post('/api/coupons', {
      headers: { ...headers, 'Idempotency-Key': randomUUID() },
      data: {
        discount_type: 'percent',
        value: '15',
        total_limit: null,
        per_client_limit: null,
        first_visit_only: firstVisit,
      },
    })
    expect(response.status()).toBe(201)
    coupons.push(await response.json())
  }
  const [ordinary, firstVisit] = coupons
  const priorResponse = await context.request.post('/api/redemptions', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: {
      coupon_id: ordinary.id,
      client_id: client.id,
      single_coupon_confirmed: true,
    },
  })
  expect(priorResponse.status()).toBe(201)
  const prior = await priorResponse.json()
  await page.goto('/')
  await page.getByRole('button', { name: 'Применить', exact: true }).click()
  const workspace = page.getByRole('region', {
    name: 'Применение купона',
    exact: true,
  })
  await workspace
    .getByLabel('Номер купона для применения', { exact: true })
    .fill(firstVisit.code)
  await workspace
    .getByRole('button', { name: 'Проверить купон', exact: true })
    .click()
  await workspace
    .getByRole('button', { name: 'Выбрать получателя', exact: true })
    .click()
  await workspace
    .getByLabel('Найти получателя скидки', { exact: true })
    .fill(client.name)
  await workspace
    .getByRole('button', { name: `Выбрать: ${client.name}`, exact: true })
    .click()
  await expect(workspace.getByRole('alert')).toContainText(
    'уже есть неотменённое применение',
  )
  const single = workspace.getByLabel(
    'Подтверждаю: на этот фактический прием применяется один купон',
    { exact: true },
  )
  const first = workspace.getByLabel(
    'Подтверждаю: это первое посещение этого специалиста с учетом прежних приемов',
    { exact: true },
  )
  await expect(single).not.toBeVisible()
  await expect(
    workspace.getByRole('button', {
      name: 'Подтвердить использование',
      exact: true,
    }),
  ).not.toBeVisible()
  await page.screenshot({
    path: info.outputPath('first-visit-unavailable.png'),
    fullPage: true,
  })

  const cancel = await context.request.post(
    `/api/redemptions/${prior.id}/cancel`,
    {
      headers,
      data: { reason: 'Исправление ошибочного купона' },
    },
  )
  expect(cancel.status()).toBe(200)
  await workspace.getByRole('button', { name: 'Изменить', exact: true }).click()
  await workspace
    .getByLabel('Найти получателя скидки', { exact: true })
    .fill(client.name)
  await workspace
    .getByRole('button', { name: `Выбрать: ${client.name}`, exact: true })
    .click()
  await expect(single).toBeVisible()
  await expect(single).not.toBeChecked()
  await expect(first).not.toBeChecked()

  // Another tab changes the history after the read-only availability check.
  const concurrentResponse = await context.request.post('/api/redemptions', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: {
      coupon_id: ordinary.id,
      client_id: client.id,
      single_coupon_confirmed: true,
    },
  })
  expect(concurrentResponse.status()).toBe(201)
  const concurrent = await concurrentResponse.json()
  await single.check()
  await first.check()
  const rejection = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/redemptions') &&
      response.request().method() === 'POST',
  )
  await workspace
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  const rejected = await rejection
  expect(rejected.status()).toBe(422)
  expect(await rejected.json()).toEqual({
    status: 'previous_redemption_exists',
  })
  await expect(workspace.getByRole('alert').first()).toContainText(
    'уже есть неотменённое применение',
  )
  const unchanged = await (
    await context.request.get(`/api/coupons/${firstVisit.id}`)
  ).json()
  expect(unchanged.coupon.used_count).toBe(0)
  const beforeReplacement = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { client_id: client.id },
    })
  ).json()
  expect(
    beforeReplacement.items.map((entry: { id: string }) => entry.id).sort(),
  ).toEqual([prior.id, concurrent.id].sort())

  expect(
    (
      await context.request.post(`/api/redemptions/${concurrent.id}/cancel`, {
        headers,
        data: { reason: 'Явная замена ошибочного применения' },
      })
    ).status(),
  ).toBe(200)
  await workspace.getByRole('button', { name: 'Изменить', exact: true }).click()
  await workspace
    .getByLabel('Найти получателя скидки', { exact: true })
    .fill(client.name)
  await workspace
    .getByRole('button', { name: `Выбрать: ${client.name}`, exact: true })
    .click()
  await expect(single).toBeVisible()
  await expect(single).not.toBeChecked()
  await expect(first).not.toBeChecked()
  await single.check()
  await first.check()
  await workspace
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  await expect(
    workspace.getByRole('heading', { name: 'Купон применён', exact: true }),
  ).toBeFocused()
  const final = await (
    await context.request.get(`/api/coupons/${firstVisit.id}`)
  ).json()
  expect(final.coupon.used_count).toBe(1)
  const history = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { client_id: client.id },
    })
  ).json()
  expect(history.items).toHaveLength(3)
  expect(
    history.items
      .filter((entry: { canceled_at: string | null }) => !entry.canceled_at)
      .map((entry: { coupon_id: string; first_visit_confirmed: boolean }) => ({
        coupon: entry.coupon_id,
        first: entry.first_visit_confirmed,
      })),
  ).toEqual([{ coupon: firstVisit.id, first: true }])
})

test('dedicated redemption checks the recipient and preserves a lost confirmation across sections', async ({
  page,
  context,
  baseURL,
}, info) => {
  const login = `redeem-flow-${randomBytes(8).toString('hex')}`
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
  const workspace = page.getByRole('region', {
    name: 'Применение купона',
    exact: true,
  })
  const recipientHistoryRequests: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/redemptions/search'))
      recipientHistoryRequests.push(request.url())
  })
  const session = await (await context.request.get('/api/auth/session')).json()
  const headers = {
    Origin: new URL(baseURL!).origin,
    'X-CSRF-Token': session.csrf_token,
  }
  const clientResponse = await context.request.post('/api/clients', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { name: 'Получатель Тестовый' },
  })
  expect(clientResponse.status()).toBe(201)
  const client = await clientResponse.json()
  const couponResponse = await context.request.post('/api/coupons', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: {
      discount_type: 'percent',
      value: '20',
      first_visit_only: true,
      total_limit: 2,
      per_client_limit: 1,
      restrictions: 'Только консультация',
    },
  })
  expect(couponResponse.status()).toBe(201)
  const coupon = await couponResponse.json()
  const number = workspace.getByLabel('Номер купона для применения', {
    exact: true,
  })
  const check = workspace.getByRole('button', {
    name: 'Проверить купон',
    exact: true,
  })
  const numberBox = await number.boundingBox()
  const checkBox = await check.boundingBox()
  expect(numberBox).not.toBeNull()
  expect(checkBox).not.toBeNull()
  expect(checkBox!.y).toBeGreaterThanOrEqual(numberBox!.y + numberBox!.height)
  await page.screenshot({
    path: info.outputPath('redeem-number.png'),
    fullPage: true,
  })
  // Choose a valid but absent number rather than depending on random issuance.
  const absent = coupon.code === '000000' ? '000001' : '000000'
  await number.fill(absent)
  await workspace
    .getByRole('button', { name: 'Проверить купон', exact: true })
    .click()
  await expect(
    workspace.getByRole('heading', { name: 'Купон не найден', exact: true }),
  ).toBeFocused()
  await expect(
    workspace.getByText(`№ ${absent}`, { exact: true }),
  ).toBeVisible()
  await expect(number).not.toBeVisible()
  await expect(
    workspace.getByRole('button', { name: 'Выбрать получателя', exact: true }),
  ).not.toBeVisible()
  await page.screenshot({
    path: info.outputPath('redeem-not-found.png'),
    fullPage: true,
  })
  await workspace
    .getByRole('button', { name: 'Проверить другой номер', exact: true })
    .click()
  await expect(number).toHaveValue(absent)
  await number.fill(coupon.code)
  await workspace
    .getByRole('button', { name: 'Проверить купон', exact: true })
    .click()
  await expect(
    workspace.getByText('Купон доступен', { exact: true }),
  ).toBeVisible()
  await expect(
    workspace.getByText('Только консультация', { exact: true }).first(),
  ).toBeVisible()
  await expect(
    workspace.getByRole('heading', { name: 'Условия купона', exact: true }),
  ).toBeFocused()
  await expect(number).not.toBeVisible()
  await expect(workspace.getByRole('note')).not.toBeVisible()
  await expect(
    workspace.getByLabel('Найти получателя скидки', { exact: true }),
  ).not.toBeVisible()
  await page.screenshot({
    path: info.outputPath('redeem-conditions.png'),
    fullPage: true,
  })
  await workspace
    .getByRole('button', { name: 'Выбрать получателя', exact: true })
    .click()
  const single = workspace.getByLabel(
    'Подтверждаю: на этот фактический прием применяется один купон',
    { exact: true },
  )
  const first = workspace.getByLabel(
    'Подтверждаю: это первое посещение этого специалиста с учетом прежних приемов',
    { exact: true },
  )
  await expect(single).not.toBeVisible()
  await workspace
    .getByLabel('Найти получателя скидки', { exact: true })
    .fill('Получатель')
  await expect(
    workspace.getByRole('button', { name: 'Найти', exact: true }),
  ).toHaveCount(0)
  await expect(
    workspace.getByRole('button', {
      name: 'Выбрать: Получатель Тестовый',
      exact: true,
    }),
  ).toBeVisible()
  await page.screenshot({
    path: info.outputPath('redeem-search-results.png'),
    fullPage: true,
  })
  await workspace
    .getByRole('button', { name: 'Выбрать: Получатель Тестовый', exact: true })
    .click()
  await expect(single).toBeVisible()
  await expect(single).not.toBeChecked()
  await expect(first).not.toBeChecked()
  expect(recipientHistoryRequests).toHaveLength(0)
  await expect(workspace.locator('.redemption-coupon-context')).toHaveText(
    `Купон № ${coupon.code} · 20 %`,
  )
  await workspace
    .getByRole('button', { name: '← Назад к условиям', exact: true })
    .click()
  await expect(single).not.toBeVisible()
  await workspace
    .getByRole('button', { name: 'Выбрать получателя', exact: true })
    .click()
  await expect(
    workspace.getByLabel('Выбранный получатель', { exact: true }),
  ).toContainText(client.name)
  await expect(single).not.toBeChecked()
  await expect(first).not.toBeChecked()
  await page.screenshot({
    path: info.outputPath('redeem-recipient.png'),
    fullPage: true,
  })
  await single.check()
  await first.check()
  let lose = true
  const keys: string[] = []
  const bodies: unknown[] = []
  await page.route('**/api/redemptions', async (route) => {
    keys.push(route.request().headers()['idempotency-key'])
    bodies.push(route.request().postDataJSON())
    if (lose) {
      lose = false
      await route.fetch()
      await route.abort('failed')
    } else await route.continue()
  })
  await workspace
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  await expect(
    workspace.getByRole('button', {
      name: 'Повторить подтверждение',
      exact: true,
    }),
  ).toBeVisible()
  await expect(workspace.getByText('Шаг 3 из 4', { exact: true })).toBeVisible()
  await expect(number).toBeDisabled()
  await expect(
    workspace.getByRole('button', { name: '← Назад к условиям', exact: true }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Шаблоны', exact: true }).click()
  await page.getByRole('button', { name: 'Применить', exact: true }).click()
  await workspace
    .getByRole('button', { name: 'Повторить подтверждение', exact: true })
    .click()
  await expect(
    workspace.getByText('Использование подтверждено.', { exact: true }),
  ).toBeVisible()
  expect(keys).toHaveLength(2)
  await expect(
    workspace.getByRole('heading', { name: 'Купон применён', exact: true }),
  ).toBeFocused()
  await expect(workspace.getByText('Шаг 4 из 4', { exact: true })).toBeVisible()
  expect(keys[0]).toBe(keys[1])
  expect(bodies[0]).toEqual(bodies[1])
  await expect(workspace.getByRole('alert')).not.toBeVisible()
  await expect(single).not.toBeVisible()
  await expect(
    workspace.getByRole('button', { name: 'Изменить', exact: true }),
  ).not.toBeVisible()
  await expect(
    workspace.getByRole('button', {
      name: 'Продолжить с этим клиентом',
      exact: true,
    }),
  ).toHaveCount(0)
  await page.screenshot({
    path: info.outputPath('redeem-completed.png'),
    fullPage: true,
  })
  const newUse = workspace.getByRole('button', {
    name: 'Новое применение купона',
    exact: true,
  })
  const centers = await newUse.evaluate((button) => {
    const range = document.createRange()
    range.selectNodeContents(button)
    const text = range.getBoundingClientRect()
    const box = button.getBoundingClientRect()
    return { text: text.x + text.width / 2, button: box.x + box.width / 2 }
  })
  expect(Math.abs(centers.text - centers.button)).toBeLessThan(2)
  const detail = await (
    await context.request.get(`/api/coupons/${coupon.id}`)
  ).json()
  expect(detail.coupon.used_count).toBe(1)
  const history = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { coupon_id: coupon.id },
    })
  ).json()
  expect(history.items).toHaveLength(1)
  expect(history.items[0].client_id).toBe(client.id)
  const receipt = workspace.getByRole('region', {
    name: 'Запись о применении',
    exact: true,
  })
  await expect(
    receipt.getByRole('heading', { name: 'Применение записано', exact: true }),
  ).toBeVisible()
  await expect(receipt.locator('time')).toHaveAttribute(
    'datetime',
    history.items[0].confirmed_at,
  )
  await expect(receipt).toContainText(history.items[0].author_name)
  await workspace
    .getByRole('button', { name: 'Новое применение купона', exact: true })
    .click()
  await expect(
    workspace.getByRole('heading', {
      name: 'Получатель и подтверждение',
      exact: true,
    }),
  ).toBeFocused()
  await expect(workspace.getByText('Шаг 3 из 4', { exact: true })).toBeVisible()
  await workspace
    .getByLabel('Найти получателя скидки', { exact: true })
    .fill('Получатель Тестовый')
  await workspace
    .getByRole('button', { name: 'Выбрать: Получатель Тестовый', exact: true })
    .click()
  await expect(workspace.getByRole('alert')).toContainText(
    'лимит этого купона уже использован',
  )
  await workspace.getByRole('button', { name: 'Изменить', exact: true }).click()
  await workspace
    .getByRole('button', { name: '+ Добавить клиента здесь', exact: true })
    .click()
  const quick = workspace.getByRole('region', {
    name: 'Новый получатель скидки',
    exact: true,
  })
  await quick
    .getByLabel('Имя / ФИО', { exact: true })
    .fill('Новый получатель без применений')
  await quick
    .getByRole('button', { name: 'Сохранить и выбрать', exact: true })
    .click()
  await expect(
    workspace.getByLabel('Выбранный получатель', { exact: true }),
  ).toContainText('Новый получатель без применений')
  await expect(single).toBeVisible()
  await expect(single).not.toBeChecked()
  await expect(first).not.toBeChecked()
  await expect(workspace.getByRole('alert')).not.toBeVisible()
  const created = await (
    await context.request.post('/api/clients/search', {
      headers,
      data: { query: 'Новый получатель без применений' },
    })
  ).json()
  expect(created.items).toHaveLength(1)
  const newHistory = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { client_id: created.items[0].id },
    })
  ).json()
  expect(newHistory.items).toHaveLength(0)
  const afterCreation = await (
    await context.request.get(`/api/coupons/${coupon.id}`)
  ).json()
  expect(afterCreation.coupon.used_count).toBe(1)
  await page.screenshot({
    path: info.outputPath('redeem-new-recipient.png'),
    fullPage: true,
  })
  await single.check()
  await first.check()
  await workspace
    .getByRole('button', { name: 'Подтвердить использование', exact: true })
    .click()
  await expect(
    workspace.getByText('Использование подтверждено.', { exact: true }),
  ).toBeVisible()
  await workspace
    .getByRole('button', { name: '← Назад к условиям', exact: true })
    .click()
  await expect(
    workspace.getByText('Купон израсходован: исчерпан общий лимит', {
      exact: true,
    }),
  ).toBeVisible()
  await workspace
    .getByRole('button', { name: 'К результату применения', exact: true })
    .click()
  await expect(
    workspace.getByRole('heading', { name: 'Купон применён', exact: true }),
  ).toBeFocused()
  await workspace
    .getByRole('button', { name: 'Отменить использование', exact: true })
    .click()
  const reason = workspace.getByLabel('Причина отмены использования', {
    exact: true,
  })
  const cancelRequests: { url: string; body: unknown }[] = []
  let loseCancellation = true
  await page.route('**/api/redemptions/*/cancel', async (route) => {
    cancelRequests.push({
      url: route.request().url(),
      body: route.request().postDataJSON(),
    })
    if (loseCancellation) {
      loseCancellation = false
      await route.fetch()
      await route.abort('failed')
    } else await route.continue()
  })
  await workspace
    .getByRole('button', { name: 'Подтвердить отмену', exact: true })
    .click()
  expect(cancelRequests).toHaveLength(0)
  await reason.fill('Ошибочное применение: проверка отмены из результата')
  await page.screenshot({
    path: info.outputPath('redeem-cancel.png'),
    fullPage: true,
  })
  await workspace
    .getByRole('button', { name: 'Подтвердить отмену', exact: true })
    .click()
  await expect(
    workspace.getByRole('button', { name: 'Повторить отмену', exact: true }),
  ).toBeVisible()
  await expect(reason).toBeDisabled()
  await expect(
    workspace.getByRole('button', {
      name: 'Новое применение купона',
      exact: true,
    }),
  ).toBeDisabled()
  await expect(
    workspace.getByRole('button', { name: '← Назад к условиям', exact: true }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.getByRole('button', { name: 'Применить', exact: true }).click()
  await workspace
    .getByRole('button', { name: 'Повторить отмену', exact: true })
    .click()
  await expect(
    workspace.getByText('Использование отменено. Лимиты освобождены.', {
      exact: true,
    }),
  ).toBeVisible()
  expect(cancelRequests).toHaveLength(2)
  await expect(
    workspace.getByRole('heading', {
      name: 'Использование отменено',
      exact: true,
    }),
  ).toBeFocused()
  expect(cancelRequests[0]).toEqual(cancelRequests[1])
  await expect(
    workspace.getByRole('button', {
      name: 'Отменить использование',
      exact: true,
    }),
  ).not.toBeVisible()
  const afterCancellation = await (
    await context.request.get(`/api/coupons/${coupon.id}`)
  ).json()
  expect(afterCancellation.coupon.used_count).toBe(1)
  const canceledHistory = await (
    await context.request.post('/api/redemptions/search', {
      headers,
      data: { coupon_id: coupon.id },
    })
  ).json()
  expect(canceledHistory.items).toHaveLength(2)
  const canceled = canceledHistory.items.find(
    (item: { client_id: string }) => item.client_id === created.items[0].id,
  )
  expect(canceled).toBeDefined()
  expect(canceled.canceled_at).not.toBeNull()
  await expect(
    receipt.getByRole('heading', { name: 'Применение отменено', exact: true }),
  ).toBeVisible()
  await expect(receipt.locator('time').nth(1)).toHaveAttribute(
    'datetime',
    canceled.canceled_at,
  )
  await expect(receipt.locator('.receipt-reason')).toHaveText(
    canceled.cancel_reason,
  )
  expect(canceled.cancel_reason).toBe(
    'Ошибочное применение: проверка отмены из результата',
  )
  expect(
    canceledHistory.items.find(
      (item: { client_id: string }) => item.client_id === client.id,
    ).canceled_at,
  ).toBeNull()
  const revoked = await context.request.post(
    `/api/coupons/${coupon.id}/revoke`,
    { headers, data: { reason: 'Тестовый отзыв' } },
  )
  expect(revoked.status()).toBe(200)
  await workspace
    .getByRole('button', { name: '← Назад к условиям', exact: true })
    .click()
  await workspace
    .getByRole('button', { name: '← Изменить номер купона', exact: true })
    .click()
  await workspace
    .getByRole('button', { name: 'Проверить купон', exact: true })
    .click()
  await expect(
    workspace.getByText('Купон отозван', { exact: true }),
  ).toBeVisible()
  await expect(
    workspace.getByLabel('Найти получателя скидки', { exact: true }),
  ).not.toBeVisible()
  await expect(
    workspace.getByRole('button', { name: 'Выбрать получателя', exact: true }),
  ).not.toBeVisible()
  await page.setViewportSize({ width: 320, height: 800 })
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320)
})
