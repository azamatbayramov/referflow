<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import RedemptionHistory from './RedemptionHistory.vue'
import EmptyState from './EmptyState.vue'
import LoadFailure from './LoadFailure.vue'

type Client = {
  id: string
  name: string
  phone: string
  external_id: string
  archived: boolean
  version: number
  created_at: string
  updated_at: string
}
type Event = { version: number; action: string; occurred_at: string }
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = '',
  ) {
    super(message)
  }
}
const props = defineProps<{ csrfToken: string; active: boolean }>()
const emit = defineEmits<{ expired: [] }>()
const items = ref<Client[]>([])
const query = ref('')
const showArchived = ref(false)
const offset = ref(0)
const hasMore = ref(false)
const loading = ref(false)
const loadError = ref('')
let retryReset = true
const error = ref('')
const notice = ref('')
const form = ref(false)
const selected = ref<Client | null>(null)
const editingField = ref<'name' | 'phone' | 'external_id' | null>(null)
const name = ref('')
const phone = ref('')
const externalID = ref('')
const busy = ref(false)
const matches = ref<Client[]>([])
const duplicatesChecked = ref(false)
const duplicatePending = ref(false)
const duplicateError = ref('')
const acknowledge = ref(false)
const events = ref<Event[]>([])
const historyRevision = ref(0)
const editor = ref<HTMLElement | null>(null)
const editorTitle = ref<HTMLElement | null>(null)
let creationKey = crypto.randomUUID()
const frozenCreate = ref<{ name: string; phone: string; external_id: string }>()
const historyPending = ref(false)
const menuClient = ref<string | null>(null)
const listTitle = ref<HTMLElement | null>(null)
let listScroll = 0
let searchController: AbortController | undefined
let duplicateController: AbortController | undefined
let alive = true
let duplicateTimer: ReturnType<typeof setTimeout> | undefined

function clearDuplicates() {
  duplicateController?.abort()
  duplicateController = undefined
  clearTimeout(duplicateTimer)
  matches.value = []
  duplicatesChecked.value = false
  duplicatePending.value = false
  duplicateError.value = ''
  acknowledge.value = false
}

async function api(
  path: string,
  body?: unknown,
  method = 'POST',
  signal?: AbortSignal,
) {
  const response = await fetch(`/api/clients${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': props.csrfToken,
      ...(path === '' ? { 'Idempotency-Key': creationKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
      : AbortSignal.timeout(10000),
  }).catch(() => {
    throw new Error('Нет связи с сервисом. Проверьте соединение и повторите.')
  })
  signal?.throwIfAborted()
  if (response.status === 401) {
    emit('expired')
    throw new Error('Сеанс завершен. Войдите снова.')
  }
  if (response.status === 409) {
    const body = await response.json()
    if (body.status === 'external_id_conflict')
      throw new ApiError(
        'Этот внешний ID уже указан у другого клиента, включая архив.',
        409,
        'external_id_conflict',
      )
    throw new ApiError(
      'Карточка уже изменена. Откройте ее заново и повторите правку.',
      409,
    )
  }
  if (!response.ok)
    throw new ApiError(
      response.status === 400
        ? 'Проверьте имя и телефон: номер должен содержать 7–15 цифр.'
        : response.status === 404
          ? 'Карточка недоступна. Обновите список.'
          : 'Не удалось выполнить действие. Попробуйте снова.',
      response.status,
    )
  return response.json()
}
async function load(reset = true) {
  searchController?.abort()
  const controller = new AbortController()
  searchController = controller
  loading.value = true
  if (!form.value) error.value = ''
  loadError.value = ''
  retryReset = reset
  const requestedOffset = reset ? 0 : offset.value + 50
  try {
    const page = await api(
      '/search',
      {
        query: query.value,
        state: showArchived.value ? 'all' : 'active',
        offset: requestedOffset,
      },
      'POST',
      controller.signal,
    )
    if (!alive || controller.signal.aborted) return
    offset.value = requestedOffset
    items.value = reset ? page.items : [...items.value, ...page.items]
    hasMore.value = page.has_more
  } catch (e) {
    if (alive && !controller.signal.aborted)
      loadError.value =
        e instanceof Error ? e.message : 'Не удалось загрузить клиентов.'
  } finally {
    if (alive && !controller.signal.aborted) loading.value = false
  }
}
function more() {
  void load(false)
}
function resetForm() {
  clearDuplicates()
  selected.value = null
  editingField.value = null
  name.value = ''
  phone.value = ''
  externalID.value = ''
  events.value = []
  frozenCreate.value = undefined
  creationKey = crypto.randomUUID()
}
async function focusEditor() {
  await nextTick()
  if (!alive) return
  editorTitle.value?.focus({ preventScroll: true })
  if (window.innerWidth <= 900) editor.value?.scrollIntoView({ block: 'start' })
}
async function create() {
  if (busy.value || frozenCreate.value || historyPending.value) return
  if (!form.value) listScroll = window.scrollY
  resetForm()
  error.value = ''
  notice.value = ''
  form.value = true
  await focusEditor()
}
async function open(client: Client) {
  if (busy.value || frozenCreate.value || historyPending.value) return
  if (!form.value) listScroll = window.scrollY
  clearDuplicates()
  error.value = ''
  notice.value = ''
  busy.value = true
  try {
    const detail = await api(`/${client.id}`, undefined, 'GET')
    if (!alive) return
    selected.value = detail.client
    editingField.value = null
    name.value = detail.client.name
    phone.value = detail.client.phone
    externalID.value = detail.client.external_id
    events.value = detail.events
    historyRevision.value++
    matches.value = []
    acknowledge.value = false
    duplicatesChecked.value = false
    frozenCreate.value = undefined
    form.value = true
    await focusEditor()
  } catch (e) {
    if (alive)
      error.value =
        e instanceof Error ? e.message : 'Не удалось открыть карточку.'
  } finally {
    if (alive) busy.value = false
  }
}
async function editField(field: 'name' | 'phone' | 'external_id') {
  if (!selected.value || busy.value || historyPending.value) return
  clearDuplicates()
  name.value = selected.value.name
  phone.value = selected.value.phone
  externalID.value = selected.value.external_id
  editingField.value = field
  error.value = ''
  notice.value = ''
  await nextTick()
  document.getElementById(`client-${field}`)?.focus()
}
function cancelEdit() {
  if (busy.value || historyPending.value) return
  clearDuplicates()
  editingField.value = null
  error.value = ''
}
async function close() {
  if (busy.value || frozenCreate.value || historyPending.value) return
  duplicateController?.abort()
  clearTimeout(duplicateTimer)
  form.value = false
  resetForm()
  await nextTick()
  listTitle.value?.focus({ preventScroll: true })
  if (window.innerWidth <= 900) window.scrollTo({ top: listScroll })
}
function changed() {
  clearDuplicates()
  if (!name.value.trim() && !phone.value.trim()) return
  duplicatePending.value = true
  duplicateTimer = setTimeout(() => void duplicates(), 350)
}
async function duplicates() {
  duplicateController?.abort()
  const controller = new AbortController()
  duplicateController = controller
  const requestedName = name.value
  const requestedPhone = phone.value
  const requestedClient = selected.value?.id
  const requestedField = editingField.value
  const previousIds = new Set(matches.value.map((client) => client.id))
  const wasAcknowledged = acknowledge.value && duplicatesChecked.value
  const current = () =>
    alive &&
    !controller.signal.aborted &&
    duplicateController === controller &&
    form.value &&
    name.value === requestedName &&
    phone.value === requestedPhone &&
    selected.value?.id === requestedClient &&
    editingField.value === requestedField
  duplicatePending.value = true
  duplicateError.value = ''
  if (!name.value.trim() && !phone.value.trim()) {
    matches.value = []
    duplicatesChecked.value = false
    duplicatePending.value = false
    return
  }
  try {
    const page = await api(
      '/search',
      { query: requestedName, phone: requestedPhone, state: 'all' },
      'POST',
      controller.signal,
    )
    if (!current()) return
    matches.value = page.items.filter((c: Client) => c.id !== requestedClient)
    acknowledge.value =
      wasAcknowledged &&
      matches.value.every((client) => previousIds.has(client.id))
    duplicatesChecked.value = true
  } catch (e) {
    if (current()) {
      matches.value = []
      duplicatesChecked.value = false
      acknowledge.value = false
      duplicateError.value = `Не удалось проверить похожие карточки. ${e instanceof Error ? e.message : 'Попробуйте снова.'}`
    }
  } finally {
    if (current()) duplicatePending.value = false
  }
}
async function save() {
  if (
    busy.value ||
    historyPending.value ||
    (selected.value && !editingField.value)
  )
    return
  error.value = ''
  notice.value = ''
  if (!name.value.trim()) {
    error.value = 'Укажите имя клиента.'
    return
  }
  clearTimeout(duplicateTimer)
  busy.value = true
  try {
    if (!frozenCreate.value) {
      await duplicates()
      if (!duplicatesChecked.value) return
      if (matches.value.length && !acknowledge.value) {
        duplicateError.value =
          'Проверьте похожие карточки и подтвердите сохранение.'
        return
      }
    }
    let client: Client
    if (selected.value)
      client = await api(
        `/${selected.value.id}`,
        {
          name: name.value,
          phone: phone.value,
          external_id: externalID.value,
          archived: selected.value.archived,
          version: selected.value.version,
        },
        'PUT',
      )
    else {
      frozenCreate.value ??= {
        name: name.value,
        phone: phone.value,
        external_id: externalID.value,
      }
      client = await api('', frozenCreate.value)
    }
    if (!alive) return
    form.value = false
    resetForm()
    notice.value = 'Карточка сохранена.'
    await load()
    busy.value = false
    await open(client)
    notice.value = 'Карточка сохранена.'
  } catch (e) {
    if (
      e instanceof ApiError &&
      (e.status === 400 || e.code === 'external_id_conflict') &&
      !selected.value
    ) {
      frozenCreate.value = undefined
      creationKey = crypto.randomUUID()
    }
    if (alive)
      error.value =
        e instanceof Error ? e.message : 'Не удалось сохранить карточку.'
  } finally {
    if (alive) busy.value = false
  }
}
async function archive() {
  if (
    !selected.value ||
    busy.value ||
    historyPending.value ||
    editingField.value
  )
    return
  busy.value = true
  error.value = ''
  try {
    await api(
      `/${selected.value.id}`,
      {
        name: selected.value.name,
        phone: selected.value.phone,
        external_id: selected.value.external_id,
        archived: !selected.value.archived,
        version: selected.value.version,
      },
      'PUT',
    )
    if (!alive) return
    form.value = false
    resetForm()
    notice.value = 'Статус карточки изменен.'
    await load()
  } catch (e) {
    if (alive)
      error.value =
        e instanceof Error ? e.message : 'Не удалось изменить статус.'
  } finally {
    if (alive) busy.value = false
  }
}
async function archiveFromList(client: Client) {
  if (busy.value || form.value || frozenCreate.value || historyPending.value)
    return
  menuClient.value = null
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await api(
      `/${client.id}`,
      {
        name: client.name,
        phone: client.phone,
        external_id: client.external_id,
        archived: !client.archived,
        version: client.version,
      },
      'PUT',
    )
    if (!alive) return
    await load()
    notice.value = client.archived
      ? 'Клиент возвращен из архива.'
      : 'Клиент отправлен в архив.'
  } catch (e) {
    if (alive)
      error.value =
        e instanceof Error ? e.message : 'Не удалось изменить статус.'
  } finally {
    if (alive) busy.value = false
  }
}
const labels: Record<string, string> = {
  created: 'Карточка создана',
  updated: 'Контакты изменены',
  archived: 'В архив',
  restored: 'Возвращена из архива',
}
watch(
  () => props.active,
  (active) => {
    if (!active) return
    if (!form.value) void load()
    else if (selected.value && !busy.value && !historyPending.value)
      historyRevision.value++
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  alive = false
  searchController?.abort()
  duplicateController?.abort()
  clearTimeout(duplicateTimer)
})
</script>

<template>
  <section
    class="clients-section"
    :class="{ 'has-client-editor': form }"
    aria-labelledby="clients-title"
  >
    <div class="clients-title-row workspace-heading">
      <div>
        <p class="eyebrow"><span class="dot"></span> Ваши клиенты</p>
        <h2 id="clients-title" ref="listTitle" tabindex="-1">
          Карточки клиентов
        </h2>
        <p class="muted">Контакты и история применений в одном месте.</p>
      </div>
      <button
        class="primary"
        type="button"
        :disabled="busy || !!frozenCreate || historyPending"
        @click="create"
      >
        Добавить клиента <span aria-hidden="true">+</span>
      </button>
    </div>
    <p v-if="error && !form" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="success" role="status">{{ notice }}</p>
    <div class="clients-grid">
      <div class="clients-list">
        <form class="client-search" role="search" @submit.prevent="load()">
          <label for="client-search">Поиск по имени или телефону</label>
          <div class="search-row">
            <input
              id="client-search"
              v-model="query"
              enterkeyhint="search"
              type="search"
              maxlength="120"
              autocomplete="off"
            /><button class="secondary" :disabled="loading" type="submit">
              Найти
            </button>
          </div>
          <label class="check-label archive-filter" for="client-state"
            ><input
              id="client-state"
              v-model="showArchived"
              type="checkbox"
              @change="load()"
            /><span>Архивированные</span></label
          >
        </form>
        <p v-if="loading" class="muted" role="status">Загружаем клиентов…</p>
        <LoadFailure
          v-else-if="loadError"
          :message="loadError"
          @retry="load(retryReset)"
        />
        <EmptyState
          v-else-if="!items.length"
          kind="client"
          :title="query ? 'Клиенты не найдены' : 'Ваши клиенты — здесь'"
          :description="
            query
              ? 'Ничего не найдено. Проверьте имя или телефон.'
              : 'Здесь появятся карточки ваших клиентов.'
          "
        />
        <ul v-if="!loading && !loadError" class="client-rows">
          <li v-for="client in items" :key="client.id" class="client-row">
            <button
              class="client-row-open"
              type="button"
              :disabled="busy || !!frozenCreate || historyPending"
              :aria-pressed="selected?.id === client.id"
              @click="open(client)"
            >
              <span
                ><strong>{{ client.name }}</strong
                ><span class="muted">{{
                  client.phone || 'Телефон не указан'
                }}</span></span
              ><span class="client-state">{{
                client.archived ? 'В архиве' : 'Открыть'
              }}</span>
            </button>
            <div
              class="client-row-actions"
              @focusout="
                ($event.currentTarget as HTMLElement).contains(
                  $event.relatedTarget as Node | null,
                ) || (menuClient = null)
              "
              @keydown.esc.stop="menuClient = null"
            >
              <button
                class="client-actions-toggle"
                type="button"
                :aria-label="`Действия: ${client.name}`"
                :aria-expanded="menuClient === client.id"
                :disabled="busy || form || !!frozenCreate || historyPending"
                @click="
                  menuClient = menuClient === client.id ? null : client.id
                "
              >
                <span aria-hidden="true">⋮</span>
              </button>
              <div v-if="menuClient === client.id" class="client-actions-menu">
                <button type="button" @click="archiveFromList(client)">
                  {{ client.archived ? 'Вернуть из архива' : 'В архив' }}
                </button>
              </div>
            </div>
          </li>
        </ul>
        <button
          v-if="hasMore && !loading && !loadError"
          class="secondary"
          type="button"
          :disabled="loading"
          @click="more"
        >
          Показать еще
        </button>
      </div>
      <section
        v-if="form"
        ref="editor"
        class="client-editor"
        aria-labelledby="client-form-title"
      >
        <div class="editor-heading">
          <h3 id="client-form-title" ref="editorTitle" tabindex="-1">
            {{ selected ? 'Карточка клиента' : 'Новый клиент' }}
          </h3>
          <button
            class="secondary"
            type="button"
            :disabled="busy || !!frozenCreate || historyPending"
            @click="close"
          >
            Закрыть
          </button>
        </div>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <p v-if="selected?.archived" class="muted">Карточка в архиве.</p>
        <dl v-if="selected" class="client-profile">
          <div
            v-for="field in ['name', 'phone', 'external_id'] as const"
            :key="field"
          >
            <dt>
              <label v-if="editingField === field" :for="`client-${field}`">
                {{
                  field === 'name'
                    ? 'Имя / ФИО'
                    : field === 'phone'
                      ? 'Телефон (необязательно)'
                      : 'Внешний ID (необязательно)'
                }}
              </label>
              <template v-else>{{
                field === 'name'
                  ? 'Имя / ФИО'
                  : field === 'phone'
                    ? 'Телефон'
                    : 'Внешний ID'
              }}</template>
            </dt>
            <dd :class="{ 'is-editing': editingField === field }">
              <template v-if="editingField === field">
                <input
                  v-if="field === 'name'"
                  id="client-name"
                  v-model="name"
                  form="client-edit-form"
                  required
                  maxlength="120"
                  autocomplete="off"
                  :disabled="busy || historyPending"
                  @input="changed"
                />
                <template v-else-if="field === 'phone'">
                  <input
                    id="client-phone"
                    v-model="phone"
                    form="client-edit-form"
                    type="tel"
                    maxlength="40"
                    autocomplete="off"
                    aria-describedby="phone-help"
                    :disabled="busy || historyPending"
                    @input="changed"
                  />
                  <p id="phone-help" class="field-help">
                    От 7 до 15 цифр. Общий номер у родственников допустим.
                  </p>
                </template>
                <input
                  v-else
                  id="client-external_id"
                  v-model="externalID"
                  form="client-edit-form"
                  maxlength="120"
                  autocomplete="off"
                  :disabled="busy || historyPending"
                />
                <div class="client-inline-actions">
                  <button
                    class="primary"
                    type="submit"
                    form="client-edit-form"
                    :disabled="busy || historyPending"
                  >
                    {{ busy ? 'Сохраняем…' : 'Сохранить изменение' }}
                  </button>
                  <button
                    class="secondary"
                    type="button"
                    :disabled="busy || historyPending"
                    @click="cancelEdit"
                  >
                    Отмена
                  </button>
                </div>
              </template>
              <span v-else>{{
                selected[field] ||
                (field === 'phone' ? 'Телефон не указан' : 'Не указан')
              }}</span>
              <button
                v-if="editingField !== field"
                class="field-edit-button"
                type="button"
                :aria-label="
                  field === 'name'
                    ? 'Изменить имя'
                    : field === 'phone'
                      ? 'Изменить телефон'
                      : 'Изменить внешний ID'
                "
                :disabled="busy || historyPending || !!editingField"
                @click="editField(field)"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  aria-hidden="true"
                >
                  <path
                    d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
            </dd>
          </div>
        </dl>
        <form
          v-if="!selected || editingField"
          id="client-edit-form"
          class="client-field-editor"
          :aria-busy="busy"
          @submit.prevent="save"
        >
          <template v-if="!selected">
            <label for="client-name">Имя / ФИО</label
            ><input
              id="client-name"
              v-model="name"
              required
              maxlength="120"
              autocomplete="off"
              :disabled="busy || !!frozenCreate || historyPending"
              @input="changed"
            />
          </template>
          <template v-if="!selected">
            <label for="client-phone"
              >Телефон <span class="muted">(необязательно)</span></label
            ><input
              id="client-phone"
              v-model="phone"
              type="tel"
              maxlength="40"
              autocomplete="off"
              :disabled="busy || !!frozenCreate || historyPending"
              aria-describedby="phone-help"
              @input="changed"
            />
            <p id="phone-help" class="field-help">
              От 7 до 15 цифр. Общий номер у родственников допустим.
            </p>
          </template>
          <template v-if="!selected">
            <label for="client-external_id">Внешний ID (необязательно)</label>
            <input
              id="client-external_id"
              v-model="externalID"
              maxlength="120"
              autocomplete="off"
              :disabled="busy || !!frozenCreate || historyPending"
            />
          </template>
          <p v-if="duplicatePending" class="muted" role="status">
            Проверяем похожие карточки…
          </p>
          <p v-if="duplicateError" class="error" role="alert">
            {{ duplicateError }}
          </p>
          <div v-if="matches.length && !duplicatePending" class="duplicate-box">
            <h4>Похожие карточки</h4>
            <p>Убедитесь, что этот человек еще не добавлен.</p>
            <ul>
              <li v-for="match in matches" :key="match.id">
                <button
                  type="button"
                  class="text-button"
                  :disabled="busy"
                  @click="open(match)"
                >
                  {{ match.name }} · {{ match.phone || 'Без телефона'
                  }}{{ match.archived ? ' · В архиве' : '' }}
                </button>
              </li>
            </ul>
            <label class="check-label"
              ><input
                v-model="acknowledge"
                type="checkbox"
                :disabled="busy"
              />Это отдельный клиент, сохранить карточку</label
            >
          </div>
          <p v-if="frozenCreate" class="field-help">
            Если ответ не пришел, повторите сохранение. Данные отправки
            сохранены до закрытия формы.
          </p>
          <button
            v-if="!selected"
            class="primary"
            type="submit"
            :disabled="busy || historyPending"
          >
            {{
              busy
                ? 'Сохраняем…'
                : frozenCreate
                  ? 'Повторить сохранение'
                  : 'Сохранить карточку'
            }}
          </button>
        </form>
        <template v-if="selected"
          ><button
            class="secondary archive-button"
            type="button"
            :disabled="busy || historyPending || !!editingField"
            @click="archive"
          >
            {{ selected.archived ? 'Вернуть из архива' : 'В архив' }}
          </button>
          <p class="field-help">
            Архивирование сохраняет карточку и ее историю.
          </p>
          <details class="client-history">
            <summary>История изменений</summary>
            <ol>
              <li v-for="event in events" :key="event.version">
                {{ labels[event.action] }} ·
                {{ new Date(event.occurred_at).toLocaleString('ru-RU') }}
              </li>
            </ol>
          </details>
          <RedemptionHistory
            :client-id="selected.id"
            :csrf-token="csrfToken"
            title="Использования купонов клиента"
            :refresh-token="historyRevision"
            @expired="emit('expired')"
            @pending="historyPending = $event"
          />
        </template>
      </section>
    </div>
  </section>
</template>
