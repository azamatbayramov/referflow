<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import CouponTermsFields from './CouponTermsFields.vue'
import {
  copyTerms,
  emptyTerms,
  type CouponTerms,
  type CouponTemplate,
} from '../coupon-terms'
import CouponShare from './CouponShare.vue'
import RedemptionHistory from './RedemptionHistory.vue'
import EmptyState from './EmptyState.vue'
import CouponDraftReview from './CouponDraftReview.vue'
import LoadFailure from './LoadFailure.vue'

type Input = ReturnType<typeof emptyTerms> & {
  referrer_client_id: string | null
  template_id: string | null
}
type Coupon = Input & {
  id: string
  code: string
  used_count: number
  status: 'available' | 'expired' | 'revoked' | 'exhausted'
  expires_at: string | null
  revoked_at: string | null
  revoke_reason: string | null
  created_at: string
  referrer_name: string | null
}
type Event = { action: string; reason: string | null; occurred_at: string }
type Client = { id: string; name: string; phone: string }
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}
const props = defineProps<{
  csrfToken: string
  initialUsage?: 'all' | 'used' | 'unused'
  redemptionPending?: boolean
  active: boolean
}>()
const usage = ref(props.initialUsage ?? 'all')
const emit = defineEmits<{
  expired: []
  templates: []
  redeem: [code?: string]
  changed: []
  pending: [value: boolean]
}>()
const templateId = ref('')
const suggestions = ref<CouponTemplate[]>([])
const suggestionError = ref('')
const items = ref<Coupon[]>([]),
  selected = ref<Coupon | null>(null),
  events = ref<Event[]>([])
const query = ref(''),
  state = ref('all'),
  offset = ref(0),
  hasMore = ref(false),
  loading = ref(false),
  busy = ref(false)
const usageRevision = ref(0)
const tab = ref<'use' | 'share' | 'history'>('use')
const usePending = computed(() => !!props.redemptionPending)
const historyPending = ref(false)
const frozenRevoke = ref<string | null>(null)
watch(
  () => historyPending.value || frozenRevoke.value !== null,
  (value) => emit('pending', value),
)
const loadError = ref('')
let retryReset = true
const listTitle = ref<HTMLElement | null>(null)
let listScroll = 0
const filterCount = computed(
  () =>
    Number(state.value !== 'all') +
    Number(usage.value !== 'all') +
    Number(!!templateId.value),
)
const form = ref(false),
  error = ref(''),
  notice = ref(''),
  reason = ref(''),
  confirmRevoke = ref(false)
const draft = ref<Input>(empty())
const copiedFrom = ref('')
const views = [
  { title: 'Все', state: 'all', usage: 'all' },
  { title: 'Доступные', state: 'available', usage: 'all' },
  { title: 'Без применений', state: 'all', usage: 'unused' },
  { title: 'С применениями', state: 'all', usage: 'used' },
] as const
function selectView(view: (typeof views)[number]) {
  state.value = view.state
  usage.value = view.usage
  void load()
}
const clientQuery = ref(''),
  clients = ref<Client[]>([]),
  clientLoading = ref(false)
const referrer = ref<Client | null>(null)
const clientSearched = ref(false)
const clientHasMore = ref(false)
const clientError = ref('')
const frozen = ref<Input | null>(null)
const templateConfirmation = ref<CouponTemplate | null>(null)
const confirmationTitle = ref<HTMLElement | null>(null)
let activeRevision = 0
watch(
  () => props.active,
  () => activeRevision++,
  { flush: 'sync' },
)
let key = crypto.randomUUID()
let alive = true
let listController: AbortController | undefined
let clientController: AbortController | undefined
const editor = ref<HTMLElement | null>(null),
  editorTitle = ref<HTMLElement | null>(null)
const labels: Record<string, string> = {
  available: 'Доступен',
  expired: 'Истек срок',
  revoked: 'Отозван',
  exhausted: 'Исчерпан лимит',
}
function empty(): Input {
  return { ...emptyTerms(), referrer_client_id: null, template_id: null }
}
async function api(
  path: string,
  body?: unknown,
  method = 'POST',
  signal?: AbortSignal,
) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': props.csrfToken,
      ...(path === '/coupons' ? { 'Idempotency-Key': key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
      : AbortSignal.timeout(10000),
  }).catch(() => {
    throw new Error('Нет связи с сервисом. Повторите действие.')
  })
  if (response.status === 401) {
    emit('expired')
    throw new Error('Сеанс завершен. Войдите снова.')
  }
  if (!response.ok) {
    throw new ApiError(
      response.status === 400
        ? path.endsWith('/revoke')
          ? 'Укажите причину отзыва (1–500 символов).'
          : 'Проверьте скидку, лимиты и срок. Если выбран шаблон или клиент, убедитесь, что он не в архиве.'
        : response.status === 429
          ? 'Слишком много запросов. Подождите минуту.'
          : response.status === 404
            ? 'Купон недоступен. Обновите список.'
            : response.status === 409
              ? 'Данные повторной отправки различаются. Проверьте поиск перед новой выдачей.'
              : 'Не удалось выполнить действие. Повторите попытку.',
      response.status,
    )
  }
  return response.json()
}
function clearFilter(filter: 'state' | 'usage' | 'template' | 'all') {
  if (filter === 'state' || filter === 'all') state.value = 'all'
  if (filter === 'usage' || filter === 'all') usage.value = 'all'
  if (filter === 'template' || filter === 'all') templateId.value = ''
  void load()
}
function detachTemplate() {
  if (busy.value || frozen.value) return
  draft.value.template_id = null
  error.value = ''
  notice.value = 'Связь с шаблоном снята. Условия черновика сохранены.'
}
async function load(reset = true) {
  listController?.abort()
  const controller = new AbortController()
  listController = controller
  loading.value = true
  if (!form.value && !selected.value) error.value = ''
  loadError.value = ''
  retryReset = reset
  const next = reset ? 0 : offset.value + 50
  try {
    const page = await api(
      '/coupons/search',
      {
        code: query.value,
        state: state.value,
        usage: usage.value,
        offset: next,
        template_id: templateId.value,
      },
      'POST',
      controller.signal,
    )
    if (!alive || controller.signal.aborted) return
    items.value = reset ? page.items : [...items.value, ...page.items]
    offset.value = next
    hasMore.value = page.has_more
  } catch (e) {
    if (alive && !controller.signal.aborted)
      loadError.value =
        e instanceof Error ? e.message : 'Не удалось загрузить купоны.'
  } finally {
    if (alive && !controller.signal.aborted) loading.value = false
  }
}
async function focusEditor() {
  await nextTick()
  if (!alive) return
  editorTitle.value?.focus({ preventScroll: true })
  editor.value?.scrollIntoView({ block: 'start' })
}
async function create(terms?: CouponTerms & { template_id?: string | null }) {
  if (
    busy.value ||
    frozen.value ||
    frozenRevoke.value !== null ||
    usePending.value ||
    historyPending.value ||
    templateConfirmation.value
  )
    return
  if (!selected.value && !form.value) listScroll = window.scrollY
  clientController?.abort()
  clientLoading.value = false
  draft.value = {
    ...(terms ? copyTerms(terms) : emptyTerms()),
    referrer_client_id: null,
    template_id: terms?.template_id ?? null,
  }
  frozen.value = null
  key = crypto.randomUUID()
  selected.value = null
  form.value = true
  error.value = ''
  notice.value = ''
  copiedFrom.value = ''
  clients.value = []
  clientQuery.value = ''
  referrer.value = null
  clientSearched.value = false
  clientHasMore.value = false
  clientError.value = ''
  await focusEditor()
  void loadSuggestions()
  return true
}
async function duplicate() {
  const source = selected.value
  if (!source) return
  if (await create(copyTerms(source))) copiedFrom.value = source.code
}
async function loadSuggestions() {
  suggestionError.value = ''
  try {
    const page = await api('/coupons/templates/search', {
      sort: 'popular',
      state: 'active',
    })
    if (alive) suggestions.value = page.items.slice(0, 3)
  } catch {
    if (alive)
      suggestionError.value =
        'Не удалось загрузить шаблоны. Можно заполнить условия вручную.'
  }
}
function templateBlocked() {
  return (
    busy.value ||
    !!frozen.value ||
    frozenRevoke.value !== null ||
    usePending.value ||
    historyPending.value ||
    !!templateConfirmation.value
  )
}
function sameTerms(a: CouponTerms, b: CouponTerms) {
  return JSON.stringify(copyTerms(a)) === JSON.stringify(copyTerms(b))
}
async function chooseTemplate(
  id: string,
  confirmed = false,
  stillCurrent?: () => boolean,
): Promise<'applied' | 'confirm' | 'blocked' | 'failed'> {
  if (templateBlocked()) return 'blocked'
  const revision = activeRevision
  const current =
    stillCurrent ?? (() => props.active && activeRevision === revision)
  busy.value = true
  error.value = ''
  try {
    const t = (await api(
      `/coupons/templates/${id}`,
      undefined,
      'GET',
    )) as CouponTemplate
    if (
      !alive ||
      !current() ||
      frozen.value ||
      frozenRevoke.value !== null ||
      usePending.value ||
      historyPending.value
    )
      return 'blocked'
    if (t.archived) {
      error.value = 'Шаблон уже в архиве. Выберите другой.'
      void loadSuggestions()
      return 'failed'
    }
    if (
      !confirmed &&
      form.value &&
      (!sameTerms(draft.value, emptyTerms()) ||
        draft.value.template_id !== null) &&
      (!sameTerms(draft.value, t) || draft.value.template_id !== t.id)
    ) {
      templateConfirmation.value = t
      return 'confirm'
    }
    if (!form.value) {
      // Keep the operation locked until the fresh template has been checked.
      busy.value = false
      const opened = await create({ ...copyTerms(t), template_id: t.id })
      return opened ? 'applied' : 'blocked'
    }
    draft.value = { ...draft.value, ...copyTerms(t), template_id: t.id }
    copiedFrom.value = ''
    return 'applied'
  } catch (e) {
    if (!alive || !current()) return 'blocked'
    error.value =
      e instanceof Error ? e.message : 'Не удалось загрузить шаблон.'
    return 'failed'
  } finally {
    if (alive) busy.value = false
  }
}
async function confirmTemplate() {
  const t = templateConfirmation.value
  if (!t) return
  templateConfirmation.value = null
  await chooseTemplate(t.id, true)
  if (alive && props.active) await focusEditor()
}
async function cancelTemplate() {
  templateConfirmation.value = null
  await focusEditor()
}
async function focusTemplateChoice() {
  await nextTick()
  if (!props.active) return
  if (templateConfirmation.value) confirmationTitle.value?.focus()
  else await focusEditor()
}
async function open(c: Coupon) {
  if (
    busy.value ||
    frozen.value ||
    frozenRevoke.value !== null ||
    ((usePending.value || historyPending.value) && selected.value?.id !== c.id)
  )
    return
  if (!selected.value) listScroll = window.scrollY
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const detail = await api(`/coupons/${c.id}`, undefined, 'GET')
    if (!alive) return
    selected.value = detail.coupon
    events.value = detail.events
    tab.value = 'use'
    form.value = false
    reason.value = ''
    confirmRevoke.value = false
    await focusEditor()
  } catch (e) {
    if (alive)
      error.value = e instanceof Error ? e.message : 'Не удалось открыть купон.'
  } finally {
    if (alive) busy.value = false
  }
}
async function findClients() {
  if (busy.value || frozen.value) return
  clientController?.abort()
  const controller = new AbortController()
  clientController = controller
  clients.value = []
  clientSearched.value = false
  clientError.value = ''
  clientLoading.value = true
  try {
    const page = await api(
      '/clients/search',
      {
        query: clientQuery.value,
        state: 'active',
      },
      'POST',
      controller.signal,
    )
    if (alive && !controller.signal.aborted) {
      clients.value = page.items
      clientHasMore.value = page.has_more
      clientSearched.value = true
    }
  } catch (e) {
    if (alive && !controller.signal.aborted)
      clientError.value =
        e instanceof Error ? e.message : 'Не удалось найти клиента.'
  } finally {
    if (alive && !controller.signal.aborted) clientLoading.value = false
  }
}
function chooseReferrer(client: Client) {
  if (busy.value || frozen.value) return
  clientController?.abort()
  clientLoading.value = false
  referrer.value = client
  draft.value.referrer_client_id = client.id
  clients.value = []
}
function clearReferrer() {
  if (busy.value || frozen.value) return
  clientController?.abort()
  clientLoading.value = false
  referrer.value = null
  draft.value.referrer_client_id = null
  clients.value = []
  clientQuery.value = ''
  clientSearched.value = false
  clientError.value = ''
}
watch(clientQuery, () => {
  clientController?.abort()
  clientLoading.value = false
  clients.value = []
  clientSearched.value = false
  clientError.value = ''
})
async function save() {
  if (busy.value || clientLoading.value || templateConfirmation.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    frozen.value ??= { ...draft.value }
    const c = await api('/coupons', frozen.value)
    if (!alive) return
    form.value = false
    frozen.value = null
    await load()
    busy.value = false
    await open(c)
    tab.value = 'share'
    notice.value = 'Купон выдан.'
  } catch (e) {
    if (alive) {
      if (e instanceof ApiError && e.status === 400) {
        frozen.value = null
        key = crypto.randomUUID()
      }
      error.value = e instanceof Error ? e.message : 'Не удалось создать купон.'
    }
  } finally {
    if (alive) busy.value = false
  }
}
async function revoke() {
  if (
    !selected.value ||
    busy.value ||
    !confirmRevoke.value ||
    historyPending.value ||
    usePending.value
  )
    return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    frozenRevoke.value ??= reason.value.trim()
    const c = await api(`/coupons/${selected.value.id}/revoke`, {
      reason: frozenRevoke.value,
    })
    if (!alive) return
    selected.value = c
    frozenRevoke.value = null
    await load()
    busy.value = false
    const previousTab = tab.value
    await open(c)
    tab.value = previousTab
    notice.value = 'Купон окончательно отозван.'
    emit('changed')
  } catch (e) {
    if (alive) {
      if (e instanceof ApiError && [400, 404].includes(e.status))
        frozenRevoke.value = null
      error.value =
        e instanceof Error ? e.message : 'Не удалось отозвать купон.'
    }
  } finally {
    if (alive) busy.value = false
  }
}
async function refreshUsage() {
  if (!selected.value) return
  const id = selected.value.id
  try {
    const detail = await api(`/coupons/${id}`, undefined, 'GET')
    if (!alive || selected.value?.id !== id) return
    selected.value = detail.coupon
    events.value = detail.events
    usageRevision.value++
    if (frozenRevoke.value !== null && detail.coupon.revoked_at) {
      frozenRevoke.value = null
      error.value = ''
      notice.value = 'Купон окончательно отозван.'
    }
    await load()
  } catch (e) {
    if (alive)
      error.value =
        e instanceof Error
          ? e.message
          : 'Обновите купон, чтобы проверить счетчик.'
  }
}
function historyChanged() {
  void refreshUsage()
  emit('changed')
}
async function close() {
  if (
    busy.value ||
    frozen.value ||
    frozenRevoke.value !== null ||
    usePending.value ||
    historyPending.value ||
    templateConfirmation.value
  )
    return
  clientController?.abort()
  clientLoading.value = false
  form.value = false
  selected.value = null
  frozen.value = null
  error.value = ''
  notice.value = ''
  await nextTick()
  listTitle.value?.focus({ preventScroll: true })
  window.scrollTo({ top: listScroll })
}
async function showList(nextUsage: 'all' | 'used' | 'unused', source = '') {
  if (
    busy.value ||
    frozen.value ||
    frozenRevoke.value !== null ||
    usePending.value ||
    historyPending.value ||
    templateConfirmation.value
  )
    return
  await close()
  usage.value = nextUsage
  state.value = 'all'
  query.value = ''
  templateId.value = source
  await load()
  return true
}
defineExpose({
  showList,
  create,
  chooseTemplate,
  focusTemplateChoice,
  focusEditor,
  refreshUsage,
})
function amount(c: Coupon) {
  return `${c.value.replace(/\.00$/, '').replace('.', ',')} ${c.discount_type === 'percent' ? '%' : '₽'}`
}
function expiry(c: Coupon) {
  if (!c.expires_on) return 'Бессрочно'
  const [y, m, d] = c.expires_on.split('-')
  return `До ${d}.${m}.${y} включительно (МСК, UTC+3)`
}
onMounted(() => void load())
onBeforeUnmount(() => {
  alive = false
  listController?.abort()
  clientController?.abort()
})
</script>

<template>
  <section class="coupons-workspace" aria-label="Купоны">
    <div v-show="!form && !selected" class="coupon-list-screen">
      <div class="clients-title-row workspace-heading">
        <div>
          <h2 id="coupons-title" ref="listTitle" tabindex="-1">Купоны</h2>
          <p class="muted">Выдавайте купоны и отмечайте их использование.</p>
        </div>
        <div class="workspace-actions">
          <button class="secondary" type="button" @click="emit('redeem')">
            Использовать купон</button
          ><button
            class="primary"
            type="button"
            :disabled="busy"
            @click="create()"
          >
            Выдать купон <span aria-hidden="true">+</span>
          </button>
        </div>
      </div>
      <details class="workflow-guide">
        <summary>Как работает рекомендация</summary>
        <ol>
          <li>
            <strong>Выдайте купон</strong
            ><span
              >Задайте скидку и передайте клиенту ссылку, QR или бумажную
              карточку.</span
            >
          </li>
          <li>
            <strong>Клиент поделится им</strong
            ><span
              >Купон можно передать близкому. Бумажная и цифровая версии
              используют одни лимиты.</span
            >
          </li>
          <li>
            <strong>Подтвердите применение</strong
            ><span
              >После реального посещения проверьте номер, выберите получателя и
              подтвердите условия.</span
            >
          </li>
        </ol>
      </details>
      <form class="coupon-search-bar" role="search" @submit.prevent="load()">
        <label class="sr-only" for="coupon-search">Номер купона</label
        ><input
          id="coupon-search"
          v-model="query"
          inputmode="numeric"
          enterkeyhint="search"
          autocomplete="off"
          maxlength="20"
          placeholder="Номер купона"
        /><button class="primary" :disabled="loading">Найти</button>
      </form>
      <div class="quick-views" role="group" aria-label="Быстрый выбор купонов">
        <button
          v-for="view in views"
          :key="view.title"
          type="button"
          :aria-pressed="state === view.state && usage === view.usage"
          :disabled="loading"
          @click="selectView(view)"
        >
          {{ view.title }}
        </button>
      </div>
      <details class="coupon-filters">
        <summary>
          Фильтры<span v-if="filterCount"> · {{ filterCount }}</span>
        </summary>
        <div class="filter-fields">
          <div>
            <label for="coupon-state">Показать купоны</label
            ><select id="coupon-state" v-model="state" @change="load()">
              <option value="all">Все</option>
              <option value="available">Доступные</option>
              <option value="exhausted">Исчерпан общий лимит</option>
              <option value="expired">Истекшие</option>
              <option value="revoked">Отозванные</option>
            </select>
          </div>
          <div>
            <label for="coupon-usage">Применения купона</label
            ><select id="coupon-usage" v-model="usage" @change="load()">
              <option value="all">Все купоны</option>
              <option value="used">Есть неотмененные применения</option>
              <option value="unused">Нет неотмененных применений</option>
            </select>
          </div>
        </div>
      </details>
      <div
        v-if="filterCount"
        class="active-filters"
        aria-label="Активные фильтры"
      >
        <button
          v-if="state !== 'all'"
          class="filter-chip"
          type="button"
          :aria-label="`Убрать фильтр: ${labels[state]}`"
          @click="clearFilter('state')"
        >
          {{ labels[state] }} <span aria-hidden="true">×</span>
        </button>
        <button
          v-if="usage !== 'all'"
          class="filter-chip"
          type="button"
          aria-label="Убрать фильтр применений"
          @click="clearFilter('usage')"
        >
          {{ usage === 'used' ? 'Есть применения' : 'Без применений' }}
          <span aria-hidden="true">×</span>
        </button>
        <button
          v-if="templateId"
          class="filter-chip"
          type="button"
          aria-label="Убрать фильтр шаблона"
          @click="clearFilter('template')"
        >
          Купоны из выбранного шаблона <span aria-hidden="true">×</span>
        </button>
        <button
          v-if="filterCount > 1"
          class="text-button"
          type="button"
          @click="clearFilter('all')"
        >
          Сбросить фильтры
        </button>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="loading" role="status" class="muted">Загружаем купоны…</p>
      <LoadFailure
        v-else-if="loadError"
        :message="loadError"
        @retry="load(retryReset)"
      />
      <EmptyState
        v-else-if="!items.length"
        :title="
          query || filterCount
            ? 'Купоны не найдены'
            : 'Первый купон — начало рекомендации'
        "
        :description="
          query || filterCount
            ? 'Проверьте номер или измените фильтры.'
            : 'Задайте скидку и передайте клиенту ссылку или бумажный купон.'
        "
      />
      <ul v-if="!loading && !loadError" class="client-rows coupon-list">
        <li v-for="c in items" :key="c.id">
          <button type="button" :disabled="busy" @click="open(c)">
            <span class="coupon-list-main"
              ><strong>№ {{ c.code }} · {{ amount(c) }}</strong
              ><span class="muted">{{ expiry(c) }}</span></span
            ><span class="coupon-list-side"
              ><span class="status-chip" :class="`status-${c.status}`">{{
                labels[c.status]
              }}</span
              ><span class="client-state">Открыть →</span></span
            >
          </button>
        </li>
      </ul>
      <button
        v-if="hasMore && !loading && !loadError"
        class="secondary"
        type="button"
        :disabled="loading"
        @click="load(false)"
      >
        Показать еще
      </button>
    </div>
    <section
      v-if="form || selected"
      ref="editor"
      class="coupon-detail-screen"
      aria-labelledby="coupon-editor-title"
    >
      <button
        class="text-button back-button"
        type="button"
        :disabled="
          busy ||
          !!frozen ||
          frozenRevoke !== null ||
          usePending ||
          historyPending ||
          !!templateConfirmation
        "
        @click="close"
      >
        ← Назад к купонам
      </button>
      <div class="editor-heading">
        <h2 id="coupon-editor-title" ref="editorTitle" tabindex="-1">
          {{ form ? 'Выдать купон' : `Купон № ${selected?.code}` }}
        </h2>
        <button
          v-if="selected && !form"
          class="secondary"
          type="button"
          :disabled="
            busy ||
            !!frozen ||
            frozenRevoke !== null ||
            usePending ||
            historyPending
          "
          @click="duplicate"
        >
          Выдать похожий
        </button>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="notice" class="success" role="status">{{ notice }}</p>
      <section
        v-if="templateConfirmation"
        class="coupon-action-card"
        aria-labelledby="replace-template-title"
      >
        <h3 id="replace-template-title" ref="confirmationTitle" tabindex="-1">
          Заменить условия черновика?
        </h3>
        <p>
          Шаблон «{{ templateConfirmation.name }}» заменит условия и источник.
          Рекомендатель сохранится.
        </p>
        <div class="workspace-actions">
          <button class="primary" type="button" @click="confirmTemplate">
            Заменить условия
          </button>
          <button class="secondary" type="button" @click="cancelTemplate">
            Отмена
          </button>
        </div>
      </section>
      <div v-if="form" class="coupon-create-card">
        <form v-if="form" :aria-busy="busy" @submit.prevent="save">
          <fieldset
            class="coupon-fields"
            :disabled="busy || !!frozen || !!templateConfirmation"
          >
            <div v-if="copiedFrom" class="copy-origin" role="note">
              <strong>На основе купона № {{ copiedFrom }}</strong>
              <p>
                Это новый самостоятельный купон. Скопированы только условия,
                включая прежнюю дату окончания. Будет новый номер и отдельный
                учет применений; рекомендателя выберите заново.
              </p>
            </div>
            <p class="form-introduction">
              Один купон — одна ссылка и номер. Сначала задайте условия, затем
              передайте его клиенту.
            </p>
            <div class="template-suggestions">
              <h4>Часто используемые шаблоны</h4>
              <p v-if="suggestionError" class="field-help">
                {{ suggestionError }}
              </p>
              <div class="template-suggestion-list">
                <button
                  v-for="t in suggestions"
                  :key="t.id"
                  class="secondary"
                  type="button"
                  :aria-pressed="draft.template_id === t.id"
                  @click="
                    chooseTemplate(t.id).then(() => focusTemplateChoice())
                  "
                >
                  {{ t.name }} ·
                  {{ t.value.replace(/\.00$/, '').replace('.', ',') }}
                  {{ t.discount_type === 'percent' ? '%' : '₽' }}
                </button>
              </div>
              <button
                class="text-button"
                type="button"
                @click="emit('templates')"
              >
                Больше шаблонов
              </button>
              <div v-if="draft.template_id" class="template-source">
                <p>
                  Условия скопированы из шаблона. Изменения касаются только
                  этого купона.
                </p>
                <button
                  class="text-button"
                  type="button"
                  @click="detachTemplate"
                >
                  Отвязать шаблон
                </button>
                <span
                  >Условия сохранятся, купон будет выдан без связи с
                  шаблоном.</span
                >
              </div>
            </div>
            <CouponTermsFields v-model="draft" prefix="issue" />
            <details class="coupon-referrer">
              <summary>Кто передаст купон (необязательно)</summary>
              <p class="field-help">
                Клиент, который передаст купон другому человеку. Это не привязка
                получателя скидки.
              </p>
              <div
                v-if="referrer"
                class="selected-recipient"
                aria-label="Кто передаст купон"
              >
                <span class="recipient-avatar" aria-hidden="true">{{
                  referrer.name.slice(0, 1)
                }}</span>
                <div>
                  <strong>{{ referrer.name }}</strong><span class="muted">{{
                    referrer.phone || 'Телефон не указан'
                  }}</span>
                </div>
                <button
                  class="text-button"
                  type="button"
                  @click="clearReferrer"
                >
                  Убрать клиента
                </button>
              </div>
              <template v-else>
                <label for="referrer-search">Найти клиента</label>
                <div class="search-row">
                  <input
                    id="referrer-search"
                    v-model="clientQuery"
                    maxlength="120"
                    type="search"
                    placeholder="Имя или телефон"
                    autocomplete="off"
                    @keydown.enter.prevent="findClients"
                  /><button
                    class="secondary"
                    type="button"
                    :disabled="clientLoading"
                    @click="findClients"
                  >
                    Искать
                  </button>
                </div>
                <p v-if="clientLoading" class="muted" role="status">
                  Ищем клиентов…
                </p>
                <p v-else-if="clientError" class="error" role="alert">
                  {{ clientError }}
                </p>
                <ul
                  v-else-if="clients.length"
                  class="recipient-results"
                  aria-label="Клиенты для передачи купона"
                >
                  <li v-for="client in clients" :key="client.id">
                    <button
                      type="button"
                      :aria-label="`Выбрать рекомендателя: ${client.name}`"
                      @click="chooseReferrer(client)"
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
                <p v-else-if="clientSearched" class="field-help">
                  Клиент не найден. Измените запрос или выдайте купон без
                  указания рекомендателя.
                </p>
                <p v-if="clientHasMore && clients.length" class="field-help">
                  Показаны первые 50 клиентов. Уточните имя или телефон.
                </p>
                <p class="referrer-optional">
                  Можно оставить без клиента — передача и применение купона
                  будут доступны.
                </p>
              </template>
            </details>
          </fieldset>
          <CouponDraftReview :terms="frozen ?? draft" />
          <p v-if="frozen && !busy" class="operation-note" role="status">
            Результат отправки еще не подтвержден. Повторите с теми же данными —
            второй купон не создастся. После перезагрузки сначала проверьте
            поиск.
          </p>
          <button
            class="primary"
            :disabled="busy || clientLoading || !!templateConfirmation"
          >
            {{
              busy
                ? 'Сохраняем…'
                : frozen
                  ? 'Повторить создание'
                  : 'Выдать купон'
            }}
          </button>
        </form>
      </div>
      <template v-else-if="selected">
        <div class="coupon-summary">
          <p class="coupon-amount">{{ amount(selected) }}</p>
          <span class="status-chip" :class="`status-${selected.status}`">{{
            labels[selected.status]
          }}</span>
          <p class="muted">
            {{ expiry(selected) }} ·
            {{
              selected.first_visit_only
                ? 'Только первое посещение'
                : 'Любые посещения'
            }}
          </p>
        </div>
        <div class="coupon-view-nav" aria-label="Действия с купоном">
          <button
            type="button"
            :aria-pressed="tab === 'use'"
            @click="tab = 'use'"
          >
            Использовать</button
          ><button
            type="button"
            :aria-pressed="tab === 'share'"
            @click="tab = 'share'"
          >
            Отправить</button
          ><button
            type="button"
            :aria-pressed="tab === 'history'"
            @click="tab = 'history'"
          >
            История
          </button>
        </div>
        <div v-show="tab === 'use'" class="coupon-action-card">
          <dl class="coupon-terms compact-terms">
            <div>
              <dt>Общий лимит</dt>
              <dd>{{ selected.total_limit ?? 'Без ограничения' }}</dd>
            </div>
            <div>
              <dt>Лимит на клиента</dt>
              <dd>{{ selected.per_client_limit ?? 'Без ограничения' }}</dd>
            </div>
            <div>
              <dt>Использовано</dt>
              <dd>{{ selected.used_count }}</dd>
            </div>
          </dl>
          <p v-if="selected.restrictions" class="template-restrictions">
            {{ selected.restrictions }}
          </p>
          <p class="field-help">
            Проверьте условия, выберите получателя и подтвердите скидку в
            разделе «Применить».
          </p>
          <button
            type="button"
            class="primary"
            :disabled="historyPending || frozenRevoke !== null"
            @click="emit('redeem', selected.code)"
          >
            Применить этот купон
          </button>
        </div>
        <CouponShare
          v-if="tab === 'share'"
          :id="selected.id"
          :coupon="selected"
        />
        <div v-show="tab === 'history'" class="coupon-action-card">
          <fieldset class="history-controls" :disabled="frozenRevoke !== null">
            <RedemptionHistory
              :coupon-id="selected.id"
              :csrf-token="csrfToken"
              :refresh-token="usageRevision"
              title="История этого купона"
              @pending="historyPending = $event"
              @expired="emit('expired')"
              @changed="historyChanged"
            />
          </fieldset>
          <details class="client-history">
            <summary>Выдача и отзыв</summary>
            <p v-if="selected.referrer_name">
              Кто передаст купон: {{ selected.referrer_name }}
            </p>
            <ol>
              <li v-for="event in events" :key="event.action">
                {{ event.action === 'created' ? 'Создан' : 'Отозван' }} ·
                {{ new Date(event.occurred_at).toLocaleString('ru-RU')
                }}<template v-if="event.reason"> · {{ event.reason }}</template>
              </li>
            </ol>
          </details>
          <p v-if="selected.revoked_at" class="error">
            Отозван {{ new Date(selected.revoked_at).toLocaleString('ru-RU') }}.
            Причина: {{ selected.revoke_reason }}
          </p>
          <details v-else class="coupon-revoke">
            <summary class="danger-text">Отозвать купон</summary>
            <form @submit.prevent="revoke">
              <p class="field-help">
                Отзыв окончательный. История сохранится, новые использования
                станут недоступны.
              </p>
              <label for="revoke-reason">Причина отзыва</label
              ><input
                id="revoke-reason"
                v-model="reason"
                required
                maxlength="500"
                :disabled="busy || frozenRevoke !== null || historyPending"
              /><label class="check-label"
                ><input
                  v-model="confirmRevoke"
                  type="checkbox"
                  required
                  :disabled="busy || frozenRevoke !== null || historyPending"
                />Понимаю, что отзыв окончательный</label
              ><button
                class="secondary danger-text"
                :disabled="
                  busy || !confirmRevoke || historyPending || usePending
                "
              >
                {{
                  frozenRevoke !== null ? 'Повторить отзыв' : 'Отозвать купон'
                }}
              </button>
              <p
                v-if="frozenRevoke !== null && !busy"
                class="operation-note"
                role="status"
              >
                Результат отзыва еще не подтвержден. Причина сохранена;
                повторная отправка не изменит её.
              </p>
            </form>
          </details>
        </div>
      </template>
    </section>
  </section>
</template>
