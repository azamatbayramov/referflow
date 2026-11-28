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
  await page.getByRole('button', { name: 'Показать', exact: true }).click()
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveAttribute(
    'type',
    'text',
  )
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveValue(password)
  await page.getByRole('button', { name: 'Скрыть', exact: true }).click()
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveAttribute(
    'type',
    'password',
  )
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
  await page.getByText('Профиль', { exact: true }).click()
  await expect(
    page.getByRole('button', { name: 'Выйти', exact: true }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.account-menu > summary')).toBeFocused()
  await expect(
    page.getByRole('button', { name: 'Выйти', exact: true }),
  ).toBeHidden()
  await page.getByText('Как работает рекомендация', { exact: true }).click()
  await expect(
    page.getByText('Клиент поделится им', { exact: true }),
  ).toBeVisible()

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
      await expect(page.locator('main h2:visible').first()).toBeFocused()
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
          page.getByRole('button', { name: /^Демо клиент с длинным именем/ }),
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
  await page.setViewportSize({
    width: info.project.name === 'mobile' ? 390 : 1440,
    height: 900,
  })
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await page.locator('.coupon-filters summary').click()
  await page
    .getByLabel('Показать купоны', { exact: true })
    .selectOption('available')
  await page
    .getByLabel('Применения купона', { exact: true })
    .selectOption('unused')
  await page.locator('.coupon-filters summary').click()
  const activeFilters = page.getByLabel('Активные фильтры', { exact: true })
  await expect(
    activeFilters.getByRole('button', {
      name: 'Убрать фильтр: Доступен',
      exact: true,
    }),
  ).toBeVisible()
  await expect(
    activeFilters.getByRole('button', {
      name: 'Убрать фильтр применений',
      exact: true,
    }),
  ).toBeVisible()
  await page.screenshot({
    path: info.outputPath('active-filters.png'),
    fullPage: true,
  })
  await activeFilters
    .getByRole('button', { name: 'Сбросить фильтры', exact: true })
    .click()
  await expect(activeFilters).toHaveCount(0)
  await expect(page.getByLabel('Номер купона', { exact: true })).toHaveValue(
    coupon.code,
  )
  await expect(
    page.getByRole('button', { name: new RegExp(`№ ${coupon.code}`) }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Выдать купон', exact: true }).click()
  await expect(page.getByLabel('Скидка, %', { exact: true })).toBeVisible()
  await page.getByLabel('Скидка, %', { exact: true }).fill('18')
  const review = page.getByRole('region', {
    name: 'Проверка перед выдачей',
    exact: true,
  })
  await page.getByLabel('Вид скидки', { exact: true }).selectOption('fixed')
  await page.getByLabel('Скидка, ₽', { exact: true }).fill('99999999999.99')
  await expect(
    review.getByRole('heading', { name: 'Укажите скидку', exact: true }),
  ).toBeVisible()
  await page.getByLabel('Скидка, ₽', { exact: true }).fill('150,50')
  await expect(
    review.getByRole('heading', { name: '150,50 ₽', exact: true }),
  ).toBeVisible()
  await page.getByLabel('Вид скидки', { exact: true }).selectOption('percent')
  await page.getByLabel('Скидка, %', { exact: true }).fill('18')
  await expect(
    review.getByRole('heading', { name: '18 %', exact: true }),
  ).toBeVisible()
  await page.getByLabel('Общий лимит', { exact: true }).selectOption('false')
  await page.getByLabel('Всего использований', { exact: true }).fill('4')
  await page
    .getByLabel('Только первое посещение специалиста', { exact: true })
    .check()
  await page.getByLabel('Указать срок действия', { exact: true }).check()
  const yesterday = new Date()
  yesterday.setUTCDate(yesterday.getUTCDate() - 2)
  await page
    .getByLabel('Последний день действия', { exact: true })
    .fill(yesterday.toISOString().slice(0, 10))
  await page
    .getByLabel('Ограничения по услугам (необязательно)')
    .fill('Только консультация\nПолные условия без сокращения.')
  await expect(review.locator('dl > div').nth(1)).toHaveText(
    'Всего применений4',
  )
  await expect(review.getByText('Только первое', { exact: true })).toBeVisible()
  await expect(review.getByRole('status')).toContainText(
    'Этот купон будет выдан уже истекшим.',
  )
  await expect(
    review.getByText('Только консультация\nПолные условия без сокращения.', {
      exact: true,
    }),
  ).toBeVisible()
  const presets = page.getByRole('group', { name: 'Быстрый выбор лимитов' })
  await presets.getByRole('button', { name: /^Одно применение/ }).click()
  await expect(
    page.getByLabel('Всего использований', { exact: true }),
  ).toHaveValue('1')
  await expect(
    page.getByLabel('Использований на клиента', { exact: true }),
  ).toHaveValue('1')
  await presets.getByRole('button', { name: /^Без лимитов/ }).click()
  await expect(page.getByLabel('Общий лимит', { exact: true })).toHaveValue(
    'true',
  )
  await expect(
    page.getByLabel('На одного клиента', { exact: true }),
  ).toHaveValue('true')
  await presets.getByRole('button', { name: /^Каждому один раз/ }).click()
  await expect(page.getByLabel('Общий лимит', { exact: true })).toHaveValue(
    'true',
  )
  await expect(
    page.getByLabel('Использований на клиента', { exact: true }),
  ).toHaveValue('1')
  await expect(page.getByLabel('Скидка, %', { exact: true })).toHaveValue('18')
  await expect(
    page.getByLabel('Только первое посещение специалиста', { exact: true }),
  ).toBeChecked()
  await expect(
    page.getByLabel('Последний день действия', { exact: true }),
  ).toHaveValue(yesterday.toISOString().slice(0, 10))
  await expect(
    page.getByLabel('Ограничения по услугам (необязательно)'),
  ).toHaveValue('Только консультация\nПолные условия без сокращения.')
  await page.getByLabel('Общий лимит', { exact: true }).selectOption('false')
  await page.getByLabel('Всего использований', { exact: true }).fill('4')
  await expect(presets.locator('[aria-pressed=true]')).toHaveCount(0)
  await page.screenshot({
    path: info.outputPath('issue-form.png'),
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Шаблоны', exact: true }).click()
  await page.getByRole('button', { name: 'Купоны', exact: true }).click()
  await expect(page.getByLabel('Скидка, %', { exact: true })).toHaveValue('18')
  await expect(
    review.getByRole('heading', { name: '18 %', exact: true }),
  ).toBeVisible()
  await page.getByLabel('Указать срок действия', { exact: true }).uncheck()
  await expect(review.getByRole('status')).toHaveCount(0)
  await expect(review.getByText('Бессрочно', { exact: true })).toBeVisible()

  await page.goto(`/c/${coupon.id}`)
  await expect(
    page.getByRole('heading', { name: `Купон № ${coupon.code}` }),
  ).toBeVisible()
  await expect(
    page.getByText(terms.restrictions, { exact: true }),
  ).toBeVisible()
  await page.getByText('Как воспользоваться купоном', { exact: true }).click()
  await expect(page.locator('.public-guide')).toContainText(
    'Бумажная и цифровая версии используют одни лимиты.',
  )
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

test('failed searches keep their filters and recover without claiming that records are missing', async ({
  page,
  context,
  baseURL,
}, info) => {
  const login = `recovery-${randomBytes(8).toString('hex')}`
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
  const signedIn = await context.request.post('/api/auth/login', {
    headers: { Origin: new URL(baseURL!).origin },
    data: { login, password },
  })
  expect(signedIn.status()).toBe(200)
  const session = await signedIn.json()
  const headers = {
    Origin: new URL(baseURL!).origin,
    'X-CSRF-Token': session.csrf_token,
  }
  const terms = {
    discount_type: 'percent',
    value: '15',
    total_limit: null,
    per_client_limit: 1,
    first_visit_only: false,
    expires_on: null,
    restrictions: '',
  }
  const couponResponse = await context.request.post('/api/coupons', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: terms,
  })
  expect(couponResponse.status()).toBe(201)
  const coupon = await couponResponse.json()
  const templateResponse = await context.request.post(
    '/api/coupons/templates',
    {
      headers: { ...headers, 'Idempotency-Key': randomUUID() },
      data: { ...terms, name: 'Восстановление шаблона', archived: false },
    },
  )
  expect(templateResponse.status()).toBe(201)
  const clientResponse = await context.request.post('/api/clients', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { name: 'Восстановление клиента', phone: '' },
  })
  expect(clientResponse.status()).toBe(201)
  await page.goto('/')

  for (const scenario of [
    {
      section: 'Купоны',
      region: 'Купоны',
      path: '**/api/coupons/search',
      field: 'Номер купона',
      query: coupon.code,
      record: `№ ${coupon.code}`,
      automatic: false,
    },
    {
      section: 'Шаблоны',
      region: 'Шаблоны купонов',
      path: '**/api/coupons/templates/search',
      field: 'Название шаблона',
      query: 'Восстановление',
      record: 'Восстановление шаблона',
      automatic: true,
    },
    {
      section: 'Клиенты',
      region: 'Карточки клиентов',
      path: '**/api/clients/search',
      field: 'Поиск по имени или телефону',
      query: 'Восстановление',
      record: 'Восстановление клиента',
      automatic: false,
    },
  ]) {
    await page
      .getByRole('button', { name: scenario.section, exact: true })
      .click()
    const region = page.getByRole('region', {
      name: scenario.region,
      exact: true,
    })
    const record = region.getByText(new RegExp(scenario.record)).first()
    await expect(record).toBeVisible()
    const bodies: unknown[] = []
    await page.route(scenario.path, async (route) => {
      bodies.push(route.request().postDataJSON())
      if (bodies.length === 1)
        await route.fulfill({ status: 503, json: { status: 'unavailable' } })
      else await route.continue()
    })
    await region
      .getByLabel(scenario.field, { exact: true })
      .fill(scenario.query)
    if (!scenario.automatic)
      await region.getByRole('button', { name: 'Найти', exact: true }).click()
    await expect(
      region.getByRole('heading', {
        name: 'Не удалось загрузить данные',
        exact: true,
      }),
    ).toBeVisible()
    await expect(record).toBeHidden()
    await expect(region.locator('.workspace-empty')).toHaveCount(0)
    await page.screenshot({
      path: info.outputPath(`recovery-${scenario.section}.png`),
      fullPage: true,
    })
    await region
      .getByRole('button', { name: 'Повторить загрузку', exact: true })
      .click()
    await expect(record).toBeVisible()
    await expect(
      region.getByRole('heading', {
        name: 'Не удалось загрузить данные',
        exact: true,
      }),
    ).toHaveCount(0)
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toEqual(bodies[0])
    await expect(
      region.getByLabel(scenario.field, { exact: true }),
    ).toHaveValue(scenario.query)
    await page.unroute(scenario.path)
  }
})
