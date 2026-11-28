<script setup lang="ts">
import { computed } from 'vue'
import type { CouponTerms } from '../coupon-terms'
const props = defineProps<{ terms: CouponTerms; template?: boolean }>()
const discount = computed(() => {
  const value = props.terms.value.trim().replace(',', '.')
  if (
    !/^\d+(\.\d{1,2})?$/.test(value) ||
    Number(value) <= 0 ||
    (props.terms.discount_type === 'percent' && Number(value) > 100) ||
    (props.terms.discount_type === 'fixed' && Number(value) > 9999999999.99)
  )
    return 'Укажите скидку'
  return `${value.replace(/\.00$/, '').replace('.', ',')} ${props.terms.discount_type === 'percent' ? '%' : '₽'}`
})
const expired = computed(() => {
  if (!props.terms.expires_on) return false
  const end = Date.parse(`${props.terms.expires_on}T23:59:59.999+03:00`)
  return Number.isFinite(end) && end < Date.now()
})
function limit(value: number | null) {
  if (value === null) return 'Без ограничения'
  return Number.isInteger(value) && value > 0 && value <= 2147483647
    ? value
    : 'Укажите количество'
}
</script>
<template>
  <section
    class="draft-review"
    :aria-label="
      template ? 'Проверка условий шаблона' : 'Проверка перед выдачей'
    "
  >
    <div class="draft-review-heading">
      <div>
        <p class="eyebrow">
          {{ template ? 'Условия будущих купонов' : 'Проверьте перед выдачей' }}
        </p>
        <h4>{{ discount }}</h4>
      </div>
      <span class="review-symbol" aria-hidden="true"
        ><svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
        >
          <path
            d="M4 5h16v5a2 2 0 0 0 0 4v5H4v-5a2 2 0 0 0 0-4V5Zm5 0v14"
          /></svg
      ></span>
    </div>
    <dl>
      <div>
        <dt>Посещения</dt>
        <dd>{{ terms.first_visit_only ? 'Только первое' : 'Любые' }}</dd>
      </div>
      <div>
        <dt>Всего применений</dt>
        <dd>{{ limit(terms.total_limit) }}</dd>
      </div>
      <div>
        <dt>На одного клиента</dt>
        <dd>{{ limit(terms.per_client_limit) }}</dd>
      </div>
      <div>
        <dt>Срок действия</dt>
        <dd>
          {{
            terms.expires_on === null
              ? 'Бессрочно'
              : terms.expires_on
                ? `По ${terms.expires_on.split('-').reverse().join('.')} · МСК`
                : 'Выберите дату'
          }}
        </dd>
      </div>
    </dl>
    <p v-if="terms.restrictions" class="review-restrictions">
      {{ terms.restrictions }}
    </p>
    <p v-if="expired" class="review-warning" role="status">
      Дата уже прошла.
      {{
        template
          ? 'Новые купоны по этому шаблону будут истекшими.'
          : 'Этот купон будет выдан уже истекшим.'
      }}
    </p>
    <p class="review-footnote">
      {{
        template
          ? 'После сохранения условия шаблона нельзя изменить. Для других условий создайте новый.'
          : 'После выдачи условия этого купона нельзя изменить. Ссылку и бумажную карточку можно передавать — лимиты у них общие.'
      }}
    </p>
  </section>
</template>
