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
        : 'Не удалось проверить купон. Повторите попытку.',
    )
  return response.json()
}
async function find() {
  if (busy.value || pending.value || props.blocked) return
  busy.value = true
  error.value = ''
  notFound.value = false
  coupon.value = null
  resultStatus.value = null
  revision.value = 0
  try {
    const page = await request('/search', {
      code: code.value.trim(),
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
  if (coupon.value?.code === value) return true
  if (busy.value || pending.value || props.blocked) return false
  code.value = value
  stage.value = 'input'
  await find()
  return true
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
    <div v-show="stage === 'input'" class="scanner-placeholder" role="note">
      <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true">
        <path
          d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M7 12h10"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        />
      </svg>
      <strong>Сканирование QR-кода</strong
      ><span>Камера появится здесь. Пока введите номер купона ниже.</span>
    </div>
    <form
      v-show="stage === 'input'"
      class="coupon-search-bar redemption-number-form"
      role="search"
      aria-label="Проверка купона"
      @submit.prevent="find"
    >
      <label class="sr-only" for="redeem-code"
        >Номер купона для применения</label
      >
      <input
        id="redeem-code"
        v-model="code"
        inputmode="numeric"
        pattern="[0-9]{6}"
        minlength="6"
        maxlength="6"
        required
        placeholder="Номер купона · 6 цифр"
        :disabled="busy || pending || blocked"
      />
      <button class="primary" :disabled="busy || pending || blocked">
        {{ busy ? 'Проверяем…' : 'Проверить купон' }}
      </button>
    </form>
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
