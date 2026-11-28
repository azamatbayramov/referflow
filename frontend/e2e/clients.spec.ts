import { randomBytes, randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { manage } from './helpers'
async function login(page: Page) {
  const user = `clients-${randomBytes(8).toString('hex')}`
  const password = randomBytes(12).toString('base64url')
  manage(
    [
      'create-user',
      '--login',
      user,
      '--name',
      'Тестовый специалист',
      '--password-stdin',
    ],
    password,
  )
  await page.goto('/')
  await page.getByLabel('Логин', { exact: true }).fill(user)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.getByRole('button', { name: 'Клиенты', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Карточки клиентов' }),
  ).toBeVisible()
}
test('external ID can be corrected after a duplicate', async ({ page }) => {
  await login(page)
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  await page.getByLabel('Имя / ФИО').fill('Первый клиент')
  await page.getByLabel('Внешний ID (необязательно)').fill('  CRM-123  ')
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(
    page.getByRole('region', { name: 'Карточка клиента' }),
  ).toContainText('CRM-123')
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  await page.getByLabel('Имя / ФИО').fill('Второй клиент')
  const externalID = page.getByLabel('Внешний ID (необязательно)')
  await externalID.fill('CRM-123')
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(page.getByRole('alert')).toContainText('Этот внешний ID')
  await expect(externalID).toBeEditable()
  await externalID.fill('CRM-456')
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(
    page.getByRole('region', { name: 'Карточка клиента' }),
  ).toContainText('CRM-456')
  const card = page.getByRole('region', { name: 'Карточка клиента' })
  await card.getByRole('button', { name: 'Изменить внешний ID' }).click()
  await externalID.fill('CRM-123')
  await card.getByRole('button', { name: 'Сохранить изменение' }).click()
  await expect(card.getByRole('alert')).toBeVisible()
  await expect(card.getByRole('alert')).toContainText('Этот внешний ID')
  await expect(externalID).toHaveValue('CRM-123')
  await externalID.fill('CRM-789')
  await card.getByRole('button', { name: 'Сохранить изменение' }).click()
  await expect(card).toContainText('CRM-789')
  await expect(card.getByRole('alert')).toHaveCount(0)
})
test('archive and restore a client from the list', async ({
  page,
  context,
  baseURL,
}) => {
  await login(page)
  const session = await (await context.request.get('/api/auth/session')).json()
  const headers = {
    Origin: new URL(baseURL!).origin,
    'X-CSRF-Token': session.csrf_token,
    'Idempotency-Key': randomUUID(),
  }
  const created = await context.request.post('/api/clients', {
    headers,
    data: { name: 'Клиент для архива', external_id: 'CRM-archive' },
  })
  expect(created.status()).toBe(201)
  const client = await created.json()
  await page.getByRole('button', { name: 'Найти', exact: true }).click()
  const actions = page.getByRole('button', {
    name: 'Действия: Клиент для архива',
  })
  const changed = await context.request.put(`/api/clients/${client.id}`, {
    headers,
    data: {
      name: client.name,
      phone: '+79991234567',
      external_id: client.external_id,
      archived: false,
      version: client.version,
    },
  })
  expect(changed.ok()).toBeTruthy()
  await actions.click()
  await page.getByRole('button', { name: 'В архив', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Карточка уже изменена')
  let detail = await (
    await context.request.get(`/api/clients/${client.id}`)
  ).json()
  expect(detail.client.archived).toBe(false)
  expect(detail.client.phone).toBe('+79991234567')
  await page.getByRole('button', { name: 'Найти', exact: true }).click()
  await actions.click()
  await page.getByRole('button', { name: 'В архив', exact: true }).click()
  await expect(actions).toHaveCount(0)
  detail = await (await context.request.get(`/api/clients/${client.id}`)).json()
  expect(detail.client.archived).toBe(true)
  expect(detail.client.external_id).toBe('CRM-archive')
  await page.getByRole('checkbox', { name: 'Архивированные' }).check()
  await actions.click()
  await page.getByRole('button', { name: 'Вернуть из архива' }).click()
  await expect(page.getByText('Клиент возвращен из архива.')).toBeVisible()
  detail = await (await context.request.get(`/api/clients/${client.id}`)).json()
  expect(detail.client.archived).toBe(false)
  expect(detail.client.external_id).toBe('CRM-archive')
})
test('find, create, correct contacts, duplicate warning, archive and restore', async ({
  page,
  context,
  baseURL,
}, info) => {
  await login(page)
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  await page.getByLabel('Имя / ФИО').fill('Анна Тестовая')
  await page.getByLabel('Телефон (необязательно)').fill('+7 (900) 000-00-01')
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(
    page.getByRole('status').filter({ hasText: 'Карточка сохранена.' }),
  ).toBeVisible()
  const session = await (await context.request.get('/api/auth/session')).json()
  const headers = {
    Origin: new URL(baseURL!).origin,
    'X-CSRF-Token': session.csrf_token,
  }
  const before = await (
    await context.request.post('/api/clients/search', {
      headers,
      data: { query: 'Анна' },
    })
  ).json()
  expect(before.items).toHaveLength(1)
  const id = before.items[0].id
  await expect(page.getByLabel('Имя / ФИО')).not.toBeVisible()
  await expect(page.getByLabel('Телефон (необязательно)')).not.toBeVisible()
  await page.screenshot({
    path: info.outputPath('client-readonly.png'),
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Изменить имя', exact: true }).click()
  await expect(
    page.locator('.client-profile > div').first().getByLabel('Имя / ФИО'),
  ).toBeFocused()
  await expect(page.getByLabel('Телефон (необязательно)')).not.toBeVisible()
  await page.getByLabel('Имя / ФИО').fill('Анна Исправленная')
  await page.screenshot({
    path: info.outputPath('client-inline-name.png'),
    fullPage: true,
  })
  await page
    .getByRole('button', { name: 'Сохранить изменение', exact: true })
    .click()
  await expect(page.getByLabel('Имя / ФИО')).not.toBeVisible()
  const renamed = await (await context.request.get(`/api/clients/${id}`)).json()
  expect(renamed.client.name).toBe('Анна Исправленная')
  expect(renamed.client.phone).toBe(before.items[0].phone)
  await page
    .getByRole('button', { name: 'Изменить телефон', exact: true })
    .click()
  await expect(
    page
      .locator('.client-profile > div')
      .nth(1)
      .getByLabel('Телефон (необязательно)'),
  ).toBeFocused()
  await expect(page.getByLabel('Имя / ФИО')).not.toBeVisible()
  await page.getByLabel('Телефон (необязательно)').fill('+7 900 000 00 02')
  await page
    .getByRole('button', { name: 'Сохранить изменение', exact: true })
    .click()
  await expect(page.getByLabel('Имя / ФИО')).not.toBeVisible()
  await page.getByRole('button', { name: 'Изменить имя', exact: true }).click()
  await page.getByLabel('Имя / ФИО').fill('Не сохранять')
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(
    page.getByRole('region', { name: 'Карточка клиента', exact: true }),
  ).toContainText(renamed.client.name)
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await page.getByLabel('Поиск по имени или телефону').fill('9000000002')
  await page.getByRole('button', { name: 'Найти', exact: true }).click()
  await page.getByRole('button', { name: /Анна Исправленная.*Открыть/ }).click()
  const after = await (await context.request.get(`/api/clients/${id}`)).json()
  expect(after.client.name).toBe('Анна Исправленная')
  expect(after.events.map((e: { action: string }) => e.action)).toEqual([
    'updated',
    'updated',
    'created',
  ])
  await page.getByRole('button', { name: 'В архив', exact: true }).click()
  await expect(
    page.getByText('Статус карточки изменен.', { exact: true }),
  ).toBeVisible()
  const control = await context.request.post('/api/clients', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { name: 'Контрольный активный' },
  })
  expect(control.status()).toBe(201)
  await page.getByLabel('Поиск по имени или телефону').fill('')
  const archived = page.getByRole('checkbox', {
    name: 'Архивированные',
    exact: true,
  })
  await expect(archived).not.toBeChecked()
  await page.getByRole('button', { name: 'Найти', exact: true }).click()
  await expect(
    page.getByRole('button', { name: /Контрольный активный.*Открыть/ }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: /Анна Исправленная.*В архиве/ }),
  ).not.toBeVisible()
  await archived.check()
  await expect(
    page.getByRole('button', { name: /Контрольный активный.*Открыть/ }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: /Анна Исправленная.*В архиве/ }),
  ).toBeVisible()
  await archived.uncheck()
  await expect(
    page.getByRole('button', { name: /Анна Исправленная.*В архиве/ }),
  ).not.toBeVisible()
  await archived.check()
  await page
    .getByRole('button', { name: /Анна Исправленная.*В архиве/ })
    .click()
  await page
    .getByRole('button', { name: 'Вернуть из архива', exact: true })
    .click()
  await archived.uncheck()
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  await page.getByLabel('Имя / ФИО').fill('Другой Тестовый')
  await page.getByLabel('Телефон (необязательно)').fill('+7 (900) 000-00-02')
  await expect(
    page.getByRole('heading', { name: 'Похожие карточки' }),
  ).toBeVisible()
  await page
    .getByRole('checkbox', { name: 'Это отдельный клиент, сохранить карточку' })
    .check()
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(
    page.getByText('Карточка сохранена.', { exact: true }),
  ).toBeVisible()
  const shared = await (
    await context.request.post('/api/clients/search', {
      headers,
      data: { query: '9000000002' },
    })
  ).json()
  expect(shared.items).toHaveLength(2)
  expect(shared.items.some((c: { id: string }) => c.id === id)).toBe(true)
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true)
})
test('retry after lost create response keeps one card without a phone', async ({
  page,
  context,
  baseURL,
}) => {
  await login(page)
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  await page.getByLabel('Имя / ФИО').fill('Без Телефона')
  await page.getByLabel('Телефон (необязательно)').fill('123')
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(page.getByRole('alert')).toContainText('Проверьте имя и телефон')
  await expect(page.getByLabel('Имя / ФИО')).toBeEnabled()
  await page.getByLabel('Телефон (необязательно)').fill('')
  let first = true
  await page.route('**/api/clients', async (route) => {
    if (first) {
      first = false
      await route.fetch()
      await route.abort('failed')
    } else await route.continue()
  })
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(page.getByLabel('Имя / ФИО')).toBeDisabled()
  await page
    .getByRole('button', { name: 'Повторить сохранение', exact: true })
    .click()
  await expect(
    page.getByText('Карточка сохранена.', { exact: true }),
  ).toBeVisible()
  const session = await (await context.request.get('/api/auth/session')).json()
  const response = await context.request.post('/api/clients/search', {
    headers: {
      Origin: new URL(baseURL!).origin,
      'X-CSRF-Token': session.csrf_token,
    },
    data: { query: 'Без Телефона' },
  })
  const result = await response.json()
  expect(result.items).toHaveLength(1)
  expect(result.items[0].phone).toBe('')
})

test('duplicate checks hide stale matches and ignore cancelled responses', async ({
  page,
}) => {
  await login(page)
  const match = (id: string, name: string) => ({
    id,
    name,
    phone: '',
    archived: false,
    version: 1,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  })
  let releaseOld!: () => void
  const oldGate = new Promise<void>((resolve) => {
    releaseOld = resolve
  })
  let oldStarted!: () => void
  const oldRequest = new Promise<void>((resolve) => {
    oldStarted = resolve
  })
  let oldFinished!: () => void
  const oldResponse = new Promise<void>((resolve) => {
    oldFinished = resolve
  })
  await page.route('**/api/clients/search', async (route) => {
    const data = route.request().postDataJSON()
    if (data.state !== 'all' || !('phone' in data)) return route.continue()
    if (data.query === 'Старый запрос') {
      oldStarted()
      await oldGate
      await route
        .fulfill({ json: { items: [match('old', 'Устаревшая карточка')] } })
        .catch(() => {})
      oldFinished()
    } else if (data.query === 'Первый') {
      await route.fulfill({
        json: { items: [match('first', 'Первое совпадение')] },
      })
    } else {
      await route.fulfill({ json: { items: [] } })
    }
  })
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  const name = page.getByLabel('Имя / ФИО')
  await name.fill('Первый')
  await expect(page.getByText('Первое совпадение')).toBeVisible()
  const confirmation = page.getByRole('checkbox', {
    name: 'Это отдельный клиент, сохранить карточку',
  })
  await confirmation.check()
  await name.fill('Старый запрос')
  await expect(page.getByText('Первое совпадение')).not.toBeVisible()
  await expect(page.getByText('Проверяем похожие карточки…')).toBeVisible()
  await oldRequest
  await name.fill('Новый запрос')
  await expect(page.getByText('Проверяем похожие карточки…')).not.toBeVisible()
  releaseOld()
  await oldResponse
  await expect(page.getByText('Устаревшая карточка')).not.toBeVisible()
  await name.fill('Первый')
  await expect(confirmation).not.toBeChecked()
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(page.getByText('Проверяем похожие карточки…')).not.toBeVisible()
})

test('recheck requires confirmation only for new matches and frozen retry keeps request', async ({
  page,
}) => {
  await login(page)
  const match = (id: string, name: string) => ({
    id,
    name,
    phone: '',
    archived: false,
    version: 1,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  })
  let searches = 0
  let creates = 0
  const requests: { key: string | undefined; body: string | null }[] = []
  await page.route('**/api/clients/search', async (route) => {
    const data = route.request().postDataJSON()
    if (data.state !== 'all' || !('phone' in data)) return route.continue()
    searches++
    const items = [match('one', 'Первое совпадение')]
    if (searches >= 2) items.push(match('two', 'Новое совпадение'))
    await route.fulfill({ json: { items } })
  })
  await page.route('**/api/clients', async (route) => {
    creates++
    requests.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    })
    if (creates === 1) {
      await route.fetch()
      await route.abort('failed')
    } else await route.continue()
  })
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  await page.getByLabel('Имя / ФИО').fill('Проверка совпадений')
  const confirmation = page.getByRole('checkbox', {
    name: 'Это отдельный клиент, сохранить карточку',
  })
  await confirmation.check()
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(page.getByText('Новое совпадение')).toBeVisible()
  await expect(confirmation).not.toBeChecked()
  expect(creates).toBe(0)
  await confirmation.check()
  await page
    .getByRole('button', { name: 'Сохранить карточку', exact: true })
    .click()
  await expect(
    page.getByRole('button', { name: 'Повторить сохранение' }),
  ).toBeVisible()
  expect(searches).toBe(3)
  await page.getByRole('button', { name: 'Повторить сохранение' }).click()
  await expect(
    page.getByText('Карточка сохранена.', { exact: true }),
  ).toBeVisible()
  expect(searches).toBe(3)
  expect(requests).toHaveLength(2)
  expect(requests[0].key).toBeTruthy()
  expect(requests[1]).toEqual(requests[0])
})

test('duplicate check errors clear on edit and cancellation clears pending state', async ({
  page,
}) => {
  await login(page)
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let started!: () => void
  const requestStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  let finished!: () => void
  const responseFinished = new Promise<void>((resolve) => {
    finished = resolve
  })
  await page.route('**/api/clients/search', async (route) => {
    const data = route.request().postDataJSON()
    if (data.state !== 'all' || !('phone' in data)) return route.continue()
    if (data.query === 'Ошибка проверки')
      return route.fulfill({ status: 500, json: {} })
    if (data.query === 'Ожидание') {
      started()
      await gate
      await route.fulfill({ status: 500, json: {} }).catch(() => {})
      finished()
      return
    }
    return route.fulfill({ json: { items: [] } })
  })
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  const name = page.getByLabel('Имя / ФИО')
  await name.fill('Ошибка проверки')
  await expect(page.getByRole('alert')).toContainText(
    'Не удалось проверить похожие карточки',
  )
  await name.fill('Ожидание')
  await expect(page.getByRole('alert')).not.toBeVisible()
  await expect(page.getByText('Проверяем похожие карточки…')).toBeVisible()
  await requestStarted
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить клиента' }).click()
  release()
  await responseFinished
  await expect(page.getByText('Проверяем похожие карточки…')).not.toBeVisible()
  await expect(page.getByRole('alert')).not.toBeVisible()
})

for (const staleOutcome of ['success', 'error'] as const) {
  test(`late ${staleOutcome} from a fetch ignoring abort cannot replace current matches`, async ({
    page,
  }) => {
    await login(page)
    await page.evaluate((outcome) => {
      const originalFetch = window.fetch.bind(window)
      let release!: () => void
      let started!: () => void
      const startedPromise = new Promise<void>((resolve) => {
        started = resolve
      })
      const staleResponse = new Promise<Response>((resolve) => {
        release = () =>
          resolve(
            outcome === 'success'
              ? new Response(
                  JSON.stringify({
                    items: [
                      {
                        id: 'stale',
                        name: 'Устаревший результат',
                        phone: '',
                        archived: false,
                      },
                    ],
                  }),
                  {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                  },
                )
              : new Response('{}', {
                  status: 500,
                  headers: { 'Content-Type': 'application/json' },
                }),
          )
      })
      window.fetch = (input, init) => {
        if (
          typeof input === 'string' &&
          input === '/api/clients/search' &&
          typeof init?.body === 'string' &&
          JSON.parse(init.body).query === 'Задержанный поиск'
        ) {
          started()
          return staleResponse
        }
        return originalFetch(input, init)
      }
      Object.assign(window, {
        staleSearch: {
          started: startedPromise,
          async release() {
            release()
            // A new browser task runs after the promise continuations handling the response.
            await new Promise<void>((resolve) => {
              const channel = new MessageChannel()
              channel.port1.onmessage = () => {
                channel.port1.close()
                channel.port2.close()
                resolve()
              }
              channel.port2.postMessage(null)
            })
          },
        },
      })
    }, staleOutcome)
    await page.route('**/api/clients/search', async (route) => {
      const data = route.request().postDataJSON()
      if (data.state !== 'all' || !('phone' in data)) return route.continue()
      return route.fulfill({
        json: {
          items: [
            {
              id: 'current',
              name: 'Актуальное совпадение',
              phone: '',
              archived: false,
            },
          ],
        },
      })
    })
    await page.getByRole('button', { name: 'Добавить клиента' }).click()
    const name = page.getByLabel('Имя / ФИО')
    await name.fill('Задержанный поиск')
    await page.evaluate(
      () =>
        (window as unknown as { staleSearch: { started: Promise<void> } })
          .staleSearch.started,
    )
    await name.fill('Актуальный поиск')
    await expect(page.getByText('Актуальное совпадение')).toBeVisible()
    const confirmation = page.getByRole('checkbox', {
      name: 'Это отдельный клиент, сохранить карточку',
    })
    await confirmation.check()
    await page.evaluate(() =>
      (
        window as unknown as { staleSearch: { release: () => Promise<void> } }
      ).staleSearch.release(),
    )
    await expect(page.getByText('Актуальное совпадение')).toBeVisible()
    await expect(confirmation).toBeChecked()
    await expect(page.getByText('Устаревший результат')).not.toBeVisible()
    await expect(
      page.getByText('Не удалось проверить похожие карточки', { exact: false }),
    ).not.toBeVisible()
    await expect(
      page.getByText('Проверяем похожие карточки…'),
    ).not.toBeVisible()
  })
}
