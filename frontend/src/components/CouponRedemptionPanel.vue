<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from 'vue'
import CouponUseForm from './CouponUseForm.vue'
import { redemptionValue } from '../redemptions'
import type { CouponTerms } from '../coupon-terms'
type Coupon = CouponTerms & {
  id: string
  code: string
  status: string
  used_count: number
}
const props = defineProps<{ csrfToken: string; blocked?: boolean }>()
const emit = defineEmits<{
  expired: []
  changed: []
  pending: [value: boolean]
}>()
const code = ref('')
const codeError = ref('')
const link = ref('')
const coupon = ref<Coupon | null>(null)
const notFound = ref(false)
const stage = ref<'input' | 'details' | 'recipient' | 'result'>('input')
const resultStatus = ref<'confirmed' | 'canceled' | null>(null)
const title = ref<HTMLElement | null>(null)
const headings = {
  input: 'Применить купон',
  details: 'Условия купона',
  recipient: 'Получатель и подтверждение',
  result: 'Купон применён',
}
const busy = ref(false),
  pending = ref(false),
  error = ref(''),
  revision = ref(0)
let alive = true
const statusLabels: Record<string, string> = {
  available: 'Купон доступен',
  exhausted: 'Купон израсходован: исчерпан общий лимит',
  expired: 'Срок действия купона истек',
  revoked: 'Купон отозван',
}
async function goTo(next: typeof stage.value) {
  if (busy.value || pending.value || props.blocked) return
  stage.value = next
  await focusCurrent()
}
async function focusCurrent() {
  await nextTick()
  if (!alive || !title.value?.getClientRects().length) return
  title.value.focus({ preventScroll: true })
  title.value.scrollIntoView({ block: 'start' })
}
function back() {
  void goTo(
    stage.value === 'recipient' || stage.value === 'result'
      ? 'details'
      : 'input',
  )
}
async function request(path: string, body?: unknown) {
  const response = await fetch(`/api/coupons${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': props.csrfToken,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  })
  if (response.status === 401) emit('expired')
  if (!response.ok)
    throw new Error(
      response.status === 429
        ? 'Слишком много запросов. Подождите минуту.'
        : response.status === 404
          ? 'Купон не найден в вашем кабинете. Проверьте специалиста на публичной карточке.'
          : 'Не удалось проверить купон. Повторите попытку.',
    )
  return response.json()
}
async function find(returnToInput = false) {
  if (busy.value || pending.value || props.blocked) return
  if (
    code.value.length > 20 ||
    /[^0-9 -]/.test(code.value) ||
    !/^[0-9]{1,6}$/.test(code.value.replace(/[ -]/g, ''))
  ) {
    codeError.value =
      'Введите от 1 до 6 цифр номера. Допустимы обычные пробелы и дефисы, всего не более 20 символов.'
    return
  }
  codeError.value = ''
  if (returnToInput) stage.value = 'input'
  busy.value = true
  error.value = ''
  notFound.value = false
  coupon.value = null
  resultStatus.value = null
  revision.value = 0
  try {
    const page = await request('/search', {
      code: code.value,
      state: 'all',
      usage: 'all',
    })
    if (!alive) return
    coupon.value = page.items[0] ?? null
    notFound.value = !coupon.value
    busy.value = false
    await goTo('details')
  } catch (e) {
    if (alive)
      error.value = e instanceof Error ? e.message : 'Нет связи с сервисом.'
  } finally {
    if (alive) busy.value = false
  }
}
async function openCode(value: string) {
  if (coupon.value?.code === value) {
    codeError.value = ''
    return true
  }
  if (busy.value || pending.value || props.blocked) return false
  codeError.value = ''
  code.value = value
  await find(true)
  return true
}
async function findLink() {
  if (busy.value || pending.value || props.blocked) return
  codeError.value = ''
  let id: string
  try {
    const url = new URL(link.value.trim())
    const match = url.pathname.match(
      /^\/c\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
    )
    if (
      url.origin !== window.location.origin ||
      url.username ||
      url.password ||
      !match
    )
      throw new Error()
    id = match[1]!
  } catch {
    error.value =
      'Вставьте полную ссылку на купон этого сервиса — такую, как в карточке клиента.'
    return
  }
  busy.value = true
  error.value = ''
  coupon.value = null
  notFound.value = false
  resultStatus.value = null
  revision.value = 0
  try {
    const detail = await request(`/${id}`)
    if (!alive) return
    coupon.value = detail.coupon
    code.value = detail.coupon.code
    busy.value = false
    await goTo('details')
  } catch (e) {
    if (alive)
      error.value = e instanceof Error ? e.message : 'Нет связи с сервисом.'
  } finally {
    if (alive) busy.value = false
  }
}
function pendingChanged(value: boolean) {
  pending.value = value
  emit('pending', value)
}
function changed() {
  void refresh()
  emit('changed')
}
function resultChanged(status: typeof resultStatus.value) {
  const previous = resultStatus.value
  resultStatus.value = status
  if (status && (stage.value === 'result' || !previous)) {
    stage.value = 'result'
    void focusCurrent()
  } else if (!status && stage.value === 'result') {
    stage.value = 'recipient'
    void focusCurrent()
  }
}
defineExpose({ openCode, refresh, focusCurrent })
async function refresh() {
  const id = coupon.value?.id
  if (!id) return
  try {
    const detail = await request(`/${id}`)
    if (alive && coupon.value?.id === id) {
      coupon.value = detail.coupon
      revision.value++
    }
  } catch {
    if (alive)
      error.value =
        'Не удалось обновить статус. Проверьте купон перед следующим использованием.'
  }
}
onBeforeUnmount(() => {
  alive = false
})
</script>
<template>
  <section class="redemption-workspace" aria-label="Применение купона">
    <button
      v-if="stage !== 'input'"
      class="text-button back-button"
      type="button"
      :disabled="busy || pending || blocked"
      @click="back"
    >
      {{
        stage === 'recipient' || stage === 'result'
          ? '← Назад к условиям'
          : '← Изменить номер купона'
      }}
    </button>
    <div class="redemption-progress" aria-hidden="true">
      <span
        v-for="(step, index) in ['input', 'details', 'recipient', 'result']"
        :key="step"
        :class="{
          'is-complete':
            index <= ['input', 'details', 'recipient', 'result'].indexOf(stage),
        }"
      ></span>
    </div>
    <div class="workspace-heading">
      <p class="eyebrow">
        Шаг
        {{
          stage === 'input'
            ? 1
            : stage === 'details'
              ? 2
              : stage === 'recipient'
                ? 3
                : 4
        }}
        из 4
      </p>
      <h2 ref="title" tabindex="-1">
        {{
          stage === 'details' && notFound
            ? 'Купон не найден'
            : stage === 'result' && resultStatus === 'canceled'
              ? 'Использование отменено'
              : headings[stage]
        }}
      </h2>
      <p v-if="stage === 'input'" class="muted">
        Проверьте купон, затем выберите получателя скидки.
      </p>
    </div>
    <form
      v-show="stage === 'input'"
      class="coupon-search-bar redemption-number-form"
      role="search"
      aria-label="Проверка купона"
      @submit.prevent="find()"
    >
      <label for="redeem-code">Номер купона для применения</label>
      <input
        id="redeem-code"
        v-model="code"
        inputmode="numeric"
        :aria-invalid="codeError ? 'true' : undefined"
        :aria-describedby="
          codeError ? 'redeem-code-help redeem-code-error' : 'redeem-code-help'
        "
        placeholder="Номер купона"
        :disabled="busy || pending || blocked"
        @input="codeError = ''"
      />
      <button class="primary" :disabled="busy || pending || blocked">
        {{ busy ? 'Проверяем…' : 'Проверить купон' }}
      </button>
      <p id="redeem-code-help" class="lookup-help">
        От 1 до 6 цифр; можно добавить обычные пробелы и дефисы, всего до 20
        символов. Пропущенные ведущие нули восстановятся автоматически.
      </p>
      <p v-if="codeError" id="redeem-code-error" class="error">
        {{ codeError }}
      </p>
    </form>
    <details
      v-show="stage === 'input'"
      class="lookup-guide link-lookup"
      @toggle="($event.target as HTMLDetailsElement).open && (codeError = '')"
    >
      <summary>Проверить по ссылке на купон</summary>
      <form @submit.prevent="findLink">
        <label for="redeem-link">Публичная ссылка на купон</label>
        <input
          id="redeem-link"
          v-model="link"
          type="url"
          required
          maxlength="2048"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder="Вставьте ссылку из карточки"
          :disabled="busy || pending || blocked"
        />
        <button class="secondary" :disabled="busy || pending || blocked">
          Проверить ссылку
        </button>
      </form>
      <p>
        Проверяем именно этот купон в вашем кабинете, а не совпадение короткого
        номера. Открытие ссылки ничего не расходует.
      </p>
    </details>
    <details v-show="stage === 'input'" class="lookup-guide">
      <summary>Клиент показывает QR-код?</summary>
      <p>
        Откройте ссылку обычной камерой телефона. Затем вставьте ее выше или
        введите номер с карточки. Сканирование внутри кабинета пока недоступно.
      </p>
    </details>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div v-if="stage === 'details' && notFound" class="coupon-not-found">
      <div class="empty-coupon-icon" aria-hidden="true">
        <svg viewBox="0 0 48 48" width="56" height="56">
          <path
            d="M8 12h32v9a4 4 0 0 0 0 8v7H8v-7a4 4 0 0 0 0-8v-9Zm22 0v24M17 20l6 8m0-8-6 8"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </div>
      <p class="empty-coupon-number">№ {{ code }}</p>
      <p>Проверьте все 6 цифр номера или попросите клиента показать купон.</p>
      <button class="primary" type="button" @click="goTo('input')">
        Проверить другой номер
      </button>
    </div>
    <template v-if="coupon">
      <div v-show="stage === 'details'" class="coupon-summary">
        <h3>Купон № {{ coupon.code }} · {{ redemptionValue(coupon) }}</h3>
        <p class="status-chip" :class="`status-${coupon.status}`" role="status">
          {{ statusLabels[coupon.status] }}
        </p>
        <p>
          {{
            coupon.expires_on
              ? `Действует до ${coupon.expires_on.split('-').reverse().join('.')} включительно (МСК)`
              : 'Без срока действия'
          }}
        </p>
        <p>
          {{
            coupon.first_visit_only
              ? 'Только первое посещение специалиста'
              : 'Любые посещения'
          }}
        </p>
        <p>
          {{
            coupon.total_limit === null
              ? 'Без общего лимита'
              : `Осталось использований: ${Math.max(0, coupon.total_limit - coupon.used_count)}`
          }}
          ·
          {{
            coupon.per_client_limit === null
              ? 'Без лимита на клиента'
              : `На клиента: ${coupon.per_client_limit}`
          }}
        </p>
        <p v-if="coupon.restrictions" class="template-restrictions">
          {{ coupon.restrictions }}
        </p>
      </div>
      <p
        v-if="stage === 'recipient' || stage === 'result'"
        class="redemption-coupon-context"
      >
        Купон № {{ coupon.code }} · {{ redemptionValue(coupon) }}
      </p>
      <button
        v-if="
          stage === 'details' && (coupon.status === 'available' || resultStatus)
        "
        class="primary"
        type="button"
        :disabled="busy || pending || blocked"
        @click="goTo(resultStatus ? 'result' : 'recipient')"
      >
        {{ resultStatus ? 'К результату применения' : 'Выбрать получателя' }}
      </button>
      <CouponUseForm
        v-show="
          (stage === 'recipient' || stage === 'result') &&
          (resultStatus ||
            coupon.status === 'available' ||
            pending ||
            revision > 0)
        "
        :key="coupon.id"
        :coupon="coupon"
        :csrf-token="csrfToken"
        :refresh-token="revision"
        :blocked="blocked"
        id-prefix="redeem"
        @expired="emit('expired')"
        @pending="pendingChanged"
        @changed="changed"
        @result="resultChanged"
      />
    </template>
  </section>
</template>
