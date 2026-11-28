<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import CouponTemplatesPanel from './components/CouponTemplatesPanel.vue'
import CouponRedemptionPanel from './components/CouponRedemptionPanel.vue'
import ClientsPanel from './components/ClientsPanel.vue'
import CouponsPanel from './components/CouponsPanel.vue'
import StatisticsPanel from './components/StatisticsPanel.vue'
import CabinetNavigation from './components/CabinetNavigation.vue'

type Session = {
  user: { id: string; login: string; name: string }
  expires_at: string
  csrf_token: string
}
const section = ref<
  'clients' | 'coupons' | 'statistics' | 'templates' | 'redeem'
>('coupons')
const clientsVisited = ref(false)
const keyboardOpen = ref(false)
const mainContent = ref<HTMLElement | null>(null)
const scrollPositions: Partial<Record<typeof section.value, number>> = {}
let navigationRevision = 0
async function selectSection(next: typeof section.value) {
  if (next === section.value) return
  navigationRevision++
  scrollPositions[section.value] = window.scrollY
  if (next === 'clients') clientsVisited.value = true
  section.value = next
  await nextTick()
  window.scrollTo({ top: scrollPositions[next] ?? 0 })
}
async function navigate(next: typeof section.value) {
  await selectSection(next)
  const heading = Array.from(
    mainContent.value?.querySelectorAll<HTMLElement>('h2') ?? [],
  ).find((element) => element.getClientRects().length)
  if (heading) {
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
  }
}
function updateKeyboard() {
  const viewport = window.visualViewport
  const focused = document.activeElement?.matches(
    'input:not([type=checkbox]):not([type=radio]), textarea, select',
  )
  keyboardOpen.value = Boolean(
    focused &&
    viewport &&
    window.innerHeight - viewport.height - viewport.offsetTop > 150,
  )
}
let keyboardFrame = 0
function queueKeyboardCheck() {
  cancelAnimationFrame(keyboardFrame)
  keyboardFrame = requestAnimationFrame(updateKeyboard)
}
const couponsPanel = ref<InstanceType<typeof CouponsPanel> | null>(null)
const redemptionPanel = ref<InstanceType<typeof CouponRedemptionPanel> | null>(
  null,
)
const redemptionPending = ref(false)
const couponHistoryPending = ref(false)
async function openRedemption(code?: string) {
  if (code && !(await redemptionPanel.value?.openCode(code))) {
    error.value =
      'Сначала завершите отправку в разделе «Применить». Ее результат еще не подтвержден.'
    return
  }
  error.value = ''
  await selectSection('redeem')
  if (code) await redemptionPanel.value?.focusCurrent()
}
async function showCoupons(usage: 'all' | 'used' | 'unused' = 'all') {
  await selectSection('coupons')
  await nextTick()
  couponsPanel.value?.showList(usage)
}
async function issueTemplate(id: string, complete: (blocked: boolean) => void) {
  const revision = navigationRevision
  const result = await couponsPanel.value?.chooseTemplate(
    id,
    false,
    () => section.value === 'templates' && navigationRevision === revision,
  )
  if (section.value !== 'templates' || navigationRevision !== revision) return
  if (result && result !== 'blocked') {
    await selectSection('coupons')
    await nextTick()
    await couponsPanel.value?.focusTemplateChoice()
  }
  complete(!result || result === 'blocked')
}
async function templateCoupons(
  id: string,
  complete: (opened: boolean) => void,
) {
  const opened = await couponsPanel.value?.showList('all', id)
  if (opened) await selectSection('coupons')
  complete(Boolean(opened))
}
function home(event: MouseEvent) {
  if (session.value) {
    event.preventDefault()
    void showCoupons()
  }
}
const state = ref<'loading' | 'unavailable' | 'guest' | 'member'>('loading')
const session = ref<Session | null>(null)
const loginName = ref('')
const password = ref('')
const passwordVisible = ref(false)
const accountMenu = ref<HTMLDetailsElement | null>(null)
function closeAccount(event: Event) {
  if (event instanceof KeyboardEvent && event.key !== 'Escape') return
  if (
    event instanceof PointerEvent &&
    accountMenu.value?.contains(event.target as Node)
  )
    return
  if (accountMenu.value?.open) {
    accountMenu.value.open = false
    if (event instanceof KeyboardEvent)
      accountMenu.value.querySelector('summary')?.focus()
  }
}
const busy = ref(false)
const error = ref('')
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let refreshController: AbortController | undefined

function showGuest(message = '') {
  clearTimeout(expiryTimer)
  redemptionPending.value = false
  couponHistoryPending.value = false
  clientsVisited.value = false
  keyboardOpen.value = false
  for (const key of Object.keys(scrollPositions))
    delete scrollPositions[key as typeof section.value]
  session.value = null
  state.value = 'guest'
  passwordVisible.value = false
  error.value = message
}
function acceptSession(value: Session) {
  clearTimeout(expiryTimer)
  if (session.value?.user.id !== value.user.id) {
    redemptionPending.value = false
    couponHistoryPending.value = false
    section.value = 'coupons'
    clientsVisited.value = false
  }
  session.value = value
  state.value = 'member'
  error.value = ''
  expiryTimer = setTimeout(
    () => showGuest('Сеанс завершен. Войдите снова.'),
    Math.max(0, Date.parse(value.expires_at) - Date.now()),
  )
}
async function refresh() {
  if (busy.value) return
  refreshController?.abort()
  const controller = new AbortController()
  refreshController = controller
  try {
    const response = await fetch('/api/auth/session', {
      credentials: 'same-origin',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    })
    if (controller.signal.aborted) return
    if (response.status === 401) {
      showGuest(session.value ? 'Сеанс завершен. Войдите снова.' : '')
    } else if (response.ok) {
      const value = (await response.json()) as Session
      if (!controller.signal.aborted) acceptSession(value)
    } else {
      throw new Error('unavailable')
    }
  } catch {
    if (controller.signal.aborted) return
    if (!session.value) state.value = 'unavailable'
    error.value = 'Не удалось связаться с сервисом. Попробуйте еще раз.'
  }
}
async function login() {
  if (busy.value) return
  refreshController?.abort()
  busy.value = true
  error.value = ''
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        login: loginName.value,
        password: password.value,
      }),
      signal: AbortSignal.timeout(10000),
    })
    if (response.ok) {
      acceptSession((await response.json()) as Session)
      password.value = ''
    } else {
      error.value =
        response.status === 401
          ? 'Неверный логин или пароль.'
          : response.status === 429
            ? 'Слишком много попыток входа. Повторите через 15 минут.'
            : response.status === 400
              ? 'Проверьте логин и пароль.'
              : 'Не удалось войти. Попробуйте еще раз.'
    }
  } catch {
    error.value = 'Не удалось связаться с сервисом. Попробуйте еще раз.'
  } finally {
    busy.value = false
  }
}
async function logout() {
  if (busy.value || !session.value) return
  refreshController?.abort()
  busy.value = true
  error.value = ''
  try {
    const response = await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-CSRF-Token': session.value.csrf_token },
      signal: AbortSignal.timeout(10000),
    })
    if (response.ok || response.status === 401) showGuest()
    else error.value = 'Не удалось завершить сеанс. Попробуйте еще раз.'
  } catch {
    error.value =
      'Не удалось завершить сеанс. Проверьте соединение и повторите.'
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  void refresh()
  window.addEventListener('focus', refresh)
  window.visualViewport?.addEventListener('resize', queueKeyboardCheck)
  document.addEventListener('focusin', queueKeyboardCheck)
  document.addEventListener('focusout', queueKeyboardCheck)
  document.addEventListener('pointerdown', closeAccount)
  document.addEventListener('keydown', closeAccount)
})
onBeforeUnmount(() => {
  refreshController?.abort()
  clearTimeout(expiryTimer)
  cancelAnimationFrame(keyboardFrame)
  window.visualViewport?.removeEventListener('resize', queueKeyboardCheck)
  document.removeEventListener('focusin', queueKeyboardCheck)
  document.removeEventListener('focusout', queueKeyboardCheck)
  document.removeEventListener('pointerdown', closeAccount)
  document.removeEventListener('keydown', closeAccount)
  window.removeEventListener('focus', refresh)
})
</script>

<template>
  <div
    class="page"
    :class="{
      'member-page': state === 'member',
      'keyboard-open': keyboardOpen,
    }"
  >
    <a class="skip-link" href="#main-content">Перейти к содержимому</a>
    <header class="header app-header">
      <a class="brand" href="/" aria-label="Referflow — главная" @click="home"
        ><img src="/favicon.svg" alt="" width="32" height="32" /><span
          >referflow</span
        ></a
      >
      <details v-if="session" ref="accountMenu" class="account-menu">
        <summary>
          <span class="account-avatar" aria-hidden="true">{{
            session.user.name.slice(0, 1).toUpperCase()
          }}</span><span>Профиль</span>
        </summary>
        <div class="account-content">
          <strong>{{ session.user.name }}</strong>
          <p class="muted">{{ session.user.login }}</p>
          <button
            class="secondary"
            type="button"
            :disabled="busy"
            @click="logout"
          >
            {{ busy ? 'Выходим…' : 'Выйти' }}
          </button>
        </div>
      </details>
      <span v-else class="header-note">Кабинет специалиста</span>
    </header>
    <CabinetNavigation v-if="session" :active="section" @select="navigate" />
    <main
      v-if="state === 'loading'"
      id="main-content"
      class="center-state"
      aria-busy="true"
      tabindex="-1"
    >
      <p role="status">Открываем ваш кабинет…</p>
    </main>
    <main
      v-else-if="state === 'unavailable'"
      id="main-content"
      class="center-state"
      tabindex="-1"
    >
      <h1>Не удалось открыть кабинет</h1>
      <p class="muted" role="alert">{{ error }}</p>
      <button class="primary" type="button" @click="refresh">
        Попробовать снова
      </button>
    </main>
    <main
      v-else-if="state === 'guest'"
      id="main-content"
      class="simple-login"
      tabindex="-1"
    >
      <section class="login-card" aria-labelledby="login-title">
        <div class="login-symbol" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="28"
            height="28"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <rect x="5" y="10" width="14" height="11" rx="2" />
            <path d="M8 10V6a4 4 0 0 1 8 0v4m-4 5v2" />
          </svg>
        </div>
        <h1 id="login-title">Вход в кабинет</h1>
        <p class="muted">Войдите, чтобы выдавать и использовать купоны.</p>
        <form :aria-busy="busy" @submit.prevent="login">
          <label for="login">Логин</label
          ><input
            id="login"
            v-model="loginName"
            name="login"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            :spellcheck="false"
            required
            maxlength="508"
            :disabled="busy"
            :aria-describedby="error ? 'login-error' : undefined"
          />
          <label for="password">Пароль</label>
          <div class="password-field">
            <input
              id="password"
              v-model="password"
              name="password"
              :type="passwordVisible ? 'text' : 'password'"
              autocomplete="current-password"
              required
              :disabled="busy"
              :aria-describedby="error ? 'login-error' : undefined"
            /><button
              class="password-toggle"
              type="button"
              :aria-pressed="passwordVisible"
              :disabled="busy"
              @click="passwordVisible = !passwordVisible"
            >
              {{ passwordVisible ? 'Скрыть' : 'Показать' }}
            </button>
          </div>
          <p v-if="error" id="login-error" class="error" role="alert">
            {{ error }}
          </p>
          <button class="primary" type="submit" :disabled="busy">
            {{ busy ? 'Входим…' : 'Войти' }}
          </button>
        </form>
        <p class="login-help">Нет доступа? Обратитесь к администратору.</p>
      </section>
    </main>
    <main
      v-else-if="session"
      id="main-content"
      ref="mainContent"
      class="cabinet workspace"
      tabindex="-1"
    >
      <h1 class="sr-only">Кабинет специалиста</h1>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <CouponsPanel
        v-show="section === 'coupons'"
        ref="couponsPanel"
        :key="session.user.id"
        :csrf-token="session.csrf_token"
        :active="section === 'coupons'"
        :redemption-pending="redemptionPending"
        @expired="showGuest('Сеанс завершен. Войдите снова.')"
        @templates="selectSection('templates')"
        @redeem="openRedemption"
        @pending="couponHistoryPending = $event"
        @changed="redemptionPanel?.refresh()"
      />
      <CouponRedemptionPanel
        v-show="section === 'redeem'"
        ref="redemptionPanel"
        :key="session.user.id"
        :csrf-token="session.csrf_token"
        :blocked="couponHistoryPending"
        @pending="redemptionPending = $event"
        @changed="couponsPanel?.refreshUsage()"
        @expired="showGuest('Сеанс завершен. Войдите снова.')"
      />
      <CouponTemplatesPanel
        v-show="section === 'templates'"
        :key="session.user.id"
        :csrf-token="session.csrf_token"
        :active="section === 'templates'"
        @issue="issueTemplate"
        @coupons="templateCoupons"
        @expired="showGuest('Сеанс завершен. Войдите снова.')"
      />
      <ClientsPanel
        v-if="clientsVisited"
        v-show="section === 'clients'"
        :key="session.user.id"
        :active="section === 'clients'"
        :csrf-token="session.csrf_token"
        @expired="showGuest('Сеанс завершен. Войдите снова.')"
      />
      <StatisticsPanel
        v-if="section === 'statistics'"
        :key="session.user.id"
        @coupons="showCoupons"
        @expired="showGuest('Сеанс завершен. Войдите снова.')"
      />
    </main>
    <footer class="app-footer">
      <span>Referflow</span><span>Купоны и рекомендации</span>
    </footer>
  </div>
</template>
