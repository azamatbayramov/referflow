<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import QuickClientForm from './QuickClientForm.vue'
import {
  redemptionRequest,
  RedemptionError,
  redemptionValue,
  type Redemption,
} from '../redemptions'
type Coupon = {
  id: string
  code: string
  status: string
  first_visit_only: boolean
  restrictions: string
  discount_type: string
  value: string
}
type Client = { id: string; name: string; phone: string }
type Input = {
  coupon_id: string
  client_id: string
  single_coupon_confirmed: boolean
  first_visit_confirmed: boolean
}
const props = defineProps<{
  coupon: Coupon
  csrfToken: string
  refreshToken: number
  blocked?: boolean
  idPrefix?: string
}>()
const emit = defineEmits<{
  expired: []
  changed: []
  pending: [pending: boolean]
  result: [status: 'confirmed' | 'canceled' | null]
}>()
const prefix = computed(() => props.idPrefix ?? 'redemption')
function receiptDate(value: string) {
  return `${new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Moscow',
  }).format(new Date(value))} МСК`
}
const eligibility = ref(''),
  checking = ref(false)
const eligibilityLabels: Record<string, string> = {
  personal_limit:
    'Для выбранного получателя лимит этого купона уже использован. Выберите другого клиента или проверьте историю.',
  previous_redemption:
    'У клиента уже есть неотменённое применение купона у этого специалиста. Купон только для первого посещения недоступен.',
  archived_client: 'Клиент находится в архиве. Выберите активного клиента.',
  revoked: 'Купон отозван.',
  expired: 'Срок действия купона истек.',
  total_limit: 'Общий лимит купона исчерпан.',
}
let eligibilityController: AbortController | undefined
async function checkEligibility() {
  eligibilityController?.abort()
  eligibility.value = ''
  checking.value = false
  if (!clientId.value || frozen.value || completed.value) return
  const current = new AbortController()
  eligibilityController = current
  checking.value = true
  try {
    const response = await fetch(
      `/api/coupons/${props.coupon.id}/eligibility`,
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': props.csrfToken,
        },
        body: JSON.stringify({ client_id: clientId.value }),
        signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]),
      },
    )
    if (response.status === 401) emit('expired')
    if (!response.ok) throw new Error()
    const result = await response.json()
    if (alive && !current.signal.aborted) eligibility.value = result.status
  } catch {
    if (alive && !current.signal.aborted) eligibility.value = 'unavailable'
  } finally {
    if (alive && !current.signal.aborted) checking.value = false
  }
}
const addingClient = ref(false),
  quickPending = ref(false)
function chooseCreated(client: Client) {
  controller?.abort()
  loading.value = false
  clients.value = [client]
  clientId.value = client.id
  addingClient.value = false
  quickPending.value = false
  selectionChanged()
}
const query = ref(''),
  clients = ref<Client[]>([]),
  clientId = ref(''),
  loading = ref(false),
  busy = ref(false),
  single = ref(false),
  first = ref(false),
  error = ref(''),
  notice = ref(''),
  frozen = ref<Input | null>(null)
const completed = ref(false)
const receipt = ref<Redemption | null>(null)
const canceling = ref(false),
  cancelReason = ref(''),
  frozenCancel = ref<string | null>(null)
const selectedClient = computed(() =>
  clients.value.find((client) => client.id === clientId.value),
)
const locked = computed(
  () =>
    busy.value ||
    !!frozen.value ||
    frozenCancel.value !== null ||
    quickPending.value ||
    !!props.blocked,
)
const searched = ref(false)
const hasMore = ref(false)
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(
  () =>
    busy.value ||
    !!frozen.value ||
    frozenCancel.value !== null ||
    quickPending.value,
  (value) => emit('pending', value),
)
let key = crypto.randomUUID()
let alive = true
let controller: AbortController | undefined
function selectionChanged() {
  completed.value = false
  emit('result', null)
  receipt.value = null
  canceling.value = false
  cancelReason.value = ''
  single.value = false
  first.value = false
  notice.value = ''
  error.value = ''
  key = crypto.randomUUID()
  void checkEligibility()
}
function choose(client: Client) {
  if (locked.value) return
  controller?.abort()
  loading.value = false
  clientId.value = client.id
  selectionChanged()
}
function changeRecipient() {
  if (locked.value) return
  clientId.value = ''
  query.value = ''
  clients.value = []
  searched.value = false
  selectionChanged()
}
function addRecipient() {
  if (locked.value) return
  controller?.abort()
  loading.value = false
  addingClient.value = true
}
watch(query, () => {
  clearTimeout(searchTimer)
  controller?.abort()
  clients.value = []
  searched.value = false
  searchTimer = setTimeout(() => void search(), 300)
})
async function search() {
  clearTimeout(searchTimer)
  if (locked.value || clientId.value || addingClient.value) return
  controller?.abort()
  const current = new AbortController()
  controller = current
  loading.value = true
  error.value = ''
  clientId.value = ''
  selectionChanged()
  try {
    const response = await fetch('/api/clients/search', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': props.csrfToken,
      },
      body: JSON.stringify({ query: query.value, state: 'active' }),
      signal: AbortSignal.any([current.signal, AbortSignal.timeout(10000)]),
    }).catch(() => {
      throw new Error('Нет связи с сервисом. Повторите поиск.')
    })
    if (response.status === 401) {
      emit('expired')
      return
    }
    if (!response.ok)
      throw new Error('Не удалось найти клиента. Повторите поиск.')
    const page = await response.json()
    if (alive && !current.signal.aborted) {
      clients.value = page.items
      hasMore.value = page.has_more
      searched.value = true
    }
  } catch (e) {
    if (alive && !current.signal.aborted)
      error.value = e instanceof Error ? e.message : 'Нет связи с сервисом.'
  } finally {
    if (alive && !current.signal.aborted) loading.value = false
  }
}
async function apply() {
  if (
    busy.value ||
    loading.value ||
    props.blocked ||
    (!frozen.value && (completed.value || eligibility.value !== 'eligible'))
  )
    return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    frozen.value ??= {
      coupon_id: props.coupon.id,
      client_id: clientId.value,
      single_coupon_confirmed: single.value,
      first_visit_confirmed: first.value,
    }
    const record = await redemptionRequest(
      '',
      props.csrfToken,
      frozen.value,
      'POST',
      key,
    )
    if (!alive) return
    frozen.value = null
    key = crypto.randomUUID()
    single.value = false
    first.value = false
    completed.value = true
    receipt.value = record
    eligibilityController?.abort()
    eligibility.value = ''
    checking.value = false
    notice.value = record.canceled_at
      ? 'Это использование уже отменено. Новая операция не создана.'
      : 'Использование подтверждено.'
    emit('result', record.canceled_at ? 'canceled' : 'confirmed')
    emit('changed')
  } catch (e) {
    if (alive) {
      if (e instanceof RedemptionError && e.status === 401) emit('expired')
      if (e instanceof RedemptionError && [400, 404, 422].includes(e.status)) {
        frozen.value = null
        key = crypto.randomUUID()
        if (e.status === 422) emit('changed')
      }
      error.value =
        e instanceof Error ? e.message : 'Не удалось подтвердить использование.'
    }
  } finally {
    if (alive) busy.value = false
  }
}
async function cancelUse() {
  if (busy.value || props.blocked || !receipt.value) return
  busy.value = true
  error.value = ''
  frozenCancel.value ??= cancelReason.value.trim()
  try {
    const record = await redemptionRequest(
      `/${receipt.value.id}/cancel`,
      props.csrfToken,
      { reason: frozenCancel.value },
    )
    if (!alive) return
    receipt.value = record
    frozenCancel.value = null
    canceling.value = false
    cancelReason.value = ''
    notice.value = 'Использование отменено. Лимиты освобождены.'
    emit('result', 'canceled')
    emit('changed')
  } catch (e) {
    if (!alive) return
    if (e instanceof RedemptionError) {
      if (e.status === 401) emit('expired')
      if ([400, 404].includes(e.status)) frozenCancel.value = null
    }
    error.value =
      e instanceof Error ? e.message : 'Не удалось отменить использование.'
  } finally {
    if (alive) busy.value = false
  }
}
async function refreshReceipt() {
  const current = receipt.value
  if (!current || busy.value || frozenCancel.value !== null) return
  try {
    const record = await redemptionRequest(
      `/${current.id}`,
      props.csrfToken,
      undefined,
      'GET',
    )
    if (
      !alive ||
      receipt.value !== current ||
      busy.value ||
      frozenCancel.value !== null
    )
      return
    receipt.value = record
    if (record.canceled_at && !current.canceled_at) {
      canceling.value = false
      notice.value = 'Использование отменено. Лимиты освобождены.'
      emit('result', 'canceled')
    }
  } catch (e) {
    if (alive && e instanceof RedemptionError && e.status === 401)
      emit('expired')
  }
}
watch(
  () => props.refreshToken,
  () => {
    if (!frozen.value) void checkEligibility()
    void refreshReceipt()
  },
)
watch(
  () => props.coupon.id,
  () => {
    controller?.abort()
    clients.value = []
    clientId.value = ''
    frozen.value = null
    selectionChanged()
  },
)
onBeforeUnmount(() => {
  alive = false
  controller?.abort()
  eligibilityController?.abort()
  clearTimeout(searchTimer)
  emit('pending', false)
})
</script>
<template>
  <section class="coupon-use" :aria-labelledby="`${prefix}-use-title`">
    <h4 :id="`${prefix}-use-title`" class="sr-only">
      Получатель и подтверждения
    </h4>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="success" role="status">{{ notice }}</p>
    <div v-show="!addingClient && !clientId" class="recipient-picker">
      <p class="field-help">
        Найдите клиента или добавьте нового. Выбор клиента еще не применяет
        купон.
      </p>
      <form
        class="client-search"
        role="search"
        aria-label="Поиск получателя скидки"
        @submit.prevent="search"
      >
        <label :for="`${prefix}-client-search`">Найти получателя скидки</label>
        <div class="search-row">
          <input
            :id="`${prefix}-client-search`"
            v-model="query"
            enterkeyhint="search"
            maxlength="120"
            type="search"
            placeholder="Имя или телефон"
            autocomplete="off"
            :disabled="locked"
          />
        </div>
      </form>
      <p v-if="loading" role="status">Ищем клиентов…</p>
      <ul
        v-else-if="clients.length"
        class="recipient-results"
        aria-label="Найденные клиенты"
      >
        <li v-for="client in clients" :key="client.id">
          <button
            type="button"
            :disabled="locked"
            :aria-label="`Выбрать: ${client.name}`"
            @click="choose(client)"
          >
            <span class="recipient-avatar" aria-hidden="true">{{
              client.name.slice(0, 1)
            }}</span>
            <span
              ><strong>{{ client.name }}</strong
              ><span class="muted">{{
                client.phone || 'Телефон не указан'
              }}</span></span
            >
            <span aria-hidden="true">→</span>
          </button>
        </li>
      </ul>
      <p v-else-if="searched" class="field-help">
        Клиент не найден. Проверьте имя или добавьте новую карточку.
      </p>
      <p v-if="!loading && hasMore && clients.length" class="field-help">
        Показаны первые 50 клиентов. Уточните имя или телефон.
      </p>
      <button
        class="secondary add-client-link"
        type="button"
        :disabled="locked"
        @click="addRecipient"
      >
        + Добавить клиента здесь
      </button>
    </div>
    <QuickClientForm
      v-if="addingClient"
      :csrf-token="csrfToken"
      @created="chooseCreated"
      @expired="emit('expired')"
      @pending="quickPending = $event"
      @cancel="addingClient = false"
    />
    <form v-show="!addingClient" @submit.prevent="apply">
      <div
        v-if="selectedClient"
        class="selected-recipient"
        aria-label="Выбранный получатель"
      >
        <span class="recipient-avatar" aria-hidden="true">{{
          selectedClient.name.slice(0, 1)
        }}</span>
        <div>
          <span class="field-help">Получатель скидки</span
          ><strong>{{ selectedClient.name }}</strong
          ><span class="muted">{{
            selectedClient.phone || 'Телефон не указан'
          }}</span>
        </div>
        <button
          v-if="!completed"
          class="text-button"
          type="button"
          :disabled="locked"
          @click="changeRecipient"
        >
          Изменить
        </button>
      </div>
      <section
        v-if="completed && receipt"
        class="operation-receipt"
        aria-label="Запись о применении"
      >
        <div class="receipt-heading">
          <span aria-hidden="true">{{ receipt.canceled_at ? '↶' : '✓' }}</span>
          <h4>
            {{
              receipt.canceled_at
                ? 'Применение отменено'
                : 'Применение записано'
            }}
          </h4>
        </div>
        <dl>
          <div>
            <dt>Подтверждено</dt>
            <dd>
              <time :datetime="receipt.confirmed_at">{{
                receiptDate(receipt.confirmed_at)
              }}</time>
            </dd>
          </div>
          <div>
            <dt>Специалист</dt>
            <dd>{{ receipt.author_name }}</dd>
          </div>
          <template v-if="receipt.canceled_at">
            <div>
              <dt>Отменено</dt>
              <dd>
                <time :datetime="receipt.canceled_at">{{
                  receiptDate(receipt.canceled_at)
                }}</time>
              </dd>
            </div>
            <div>
              <dt>Причина отмены</dt>
              <dd class="receipt-reason">{{ receipt.cancel_reason }}</dd>
            </div>
          </template>
        </dl>
        <p>
          {{
            receipt.canceled_at
              ? 'Лимиты освобождены. Отмена сохранена в истории.'
              : 'Повторно нажимать подтверждение не нужно. Запись сохранена в истории купона и клиента.'
          }}
        </p>
      </section>
      <fieldset class="coupon-fields" :disabled="locked">
        <p v-if="checking" role="status">Проверяем доступность для клиента…</p>
        <p
          v-else-if="!completed && eligibility && eligibility !== 'eligible'"
          class="error"
          role="alert"
        >
          {{
            eligibilityLabels[eligibility] ||
            'Не удалось проверить доступность для клиента.'
          }}
        </p>
        <button
          v-if="!completed && eligibility === 'unavailable'"
          class="secondary"
          type="button"
          @click="checkEligibility"
        >
          Повторить проверку
        </button>
        <div
          v-show="!completed && (eligibility === 'eligible' || !!frozen)"
          class="recipient-confirmations"
        >
          <h4>Подтверждения перед применением</h4>
          <p class="use-value">
            Купон № {{ coupon.code }} · {{ redemptionValue(coupon) }}
          </p>
          <p v-if="coupon.restrictions" class="use-restrictions">
            {{ coupon.restrictions }}
          </p>
          <p class="field-help">Проверьте условия и отметьте подтверждения.</p>
          <label class="check-label"
            ><input
              v-model="single"
              type="checkbox"
              :required="!completed && eligibility === 'eligible'"
            /><span
              >Подтверждаю: на этот фактический прием применяется один
              купон</span
            ></label
          >
          <label v-if="coupon.first_visit_only" class="check-label"
            ><input
              v-model="first"
              type="checkbox"
              :required="!completed && eligibility === 'eligible'"
            /><span
              >Подтверждаю: это первое посещение этого специалиста с учетом
              прежних приемов</span
            ></label
          >
        </div>
      </fieldset>
      <p v-if="frozen" class="field-help">
        Результат отправки мог сохраниться. Повторите тот же запрос; после
        перезагрузки сначала проверьте историю.
      </p>
      <p v-else-if="!completed && coupon.status !== 'available'" class="muted">
        Купон недоступен для нового использования.
      </p>
      <button
        v-show="!completed && (eligibility === 'eligible' || !!frozen)"
        class="primary"
        :disabled="
          busy ||
          loading ||
          blocked ||
          (!frozen && (checking || eligibility !== 'eligible')) ||
          (!frozen && coupon.status !== 'available')
        "
      >
        {{
          busy
            ? 'Подтверждаем…'
            : frozen
              ? 'Повторить подтверждение'
              : 'Подтвердить использование'
        }}
      </button>
    </form>
    <div v-if="completed && !addingClient" class="redemption-next-actions">
      <form v-if="canceling" class="cancel-form" @submit.prevent="cancelUse">
        <label :for="`${prefix}-cancel-reason`"
          >Причина отмены использования</label
        >
        <input
          :id="`${prefix}-cancel-reason`"
          v-model="cancelReason"
          required
          maxlength="500"
          :disabled="busy || frozenCancel !== null || blocked"
        />
        <p class="field-help">
          Отмена сохранит историю и освободит лимиты. Отзыв и срок купона
          останутся в силе.
        </p>
        <p v-if="frozenCancel !== null" class="field-help">
          Результат отмены пока неизвестен. Повторите запрос с той же причиной.
        </p>
        <div class="search-row">
          <button class="secondary" :disabled="busy || blocked">
            {{
              busy
                ? 'Отменяем…'
                : frozenCancel !== null
                  ? 'Повторить отмену'
                  : 'Подтвердить отмену'
            }}
          </button>
          <button
            class="text-button"
            type="button"
            :disabled="locked"
            @click="canceling = false"
          >
            Не отменять
          </button>
        </div>
      </form>
      <button
        v-else-if="receipt && !receipt.canceled_at"
        type="button"
        class="secondary"
        :disabled="locked"
        @click="canceling = true"
      >
        Отменить использование
      </button>
      <button
        type="button"
        class="primary"
        :disabled="locked"
        @click="changeRecipient"
      >
        Новое применение купона
      </button>
    </div>
  </section>
</template>
