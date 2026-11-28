<script setup lang="ts" generic="T extends CouponTerms">
import { computed } from 'vue'
import type { CouponTerms } from '../coupon-terms'
const terms = defineModel<T>({ required: true })
defineProps<{ prefix: string }>()
const unlimitedTotal = computed({
  get: () => terms.value.total_limit === null,
  set: (value: boolean) => {
    terms.value.total_limit = value ? null : 1
  },
})
const unlimitedPersonal = computed({
  get: () => terms.value.per_client_limit === null,
  set: (value: boolean) => {
    terms.value.per_client_limit = value ? null : 1
  },
})
const timed = computed({
  get: () => terms.value.expires_on !== null,
  set: (value: boolean) => {
    terms.value.expires_on = value ? '' : null
  },
})
const limitPresets = [
  {
    title: 'Одно применение',
    hint: 'Один раз для одного человека',
    total: 1,
    personal: 1,
  },
  {
    title: 'Каждому один раз',
    hint: 'Общий лимит не ограничен',
    total: null,
    personal: 1,
  },
  {
    title: 'Без лимитов',
    hint: 'Общий и личный лимит не заданы',
    total: null,
    personal: null,
  },
]
function applyLimits(total: number | null, personal: number | null) {
  terms.value.total_limit = total
  terms.value.per_client_limit = personal
}
</script>
<template>
  <div class="coupon-term-fields">
    <section
      class="terms-section"
      :aria-labelledby="`${prefix}-discount-heading`"
    >
      <div class="terms-section-heading">
        <span aria-hidden="true">1</span>
        <div>
          <h4 :id="`${prefix}-discount-heading`">Размер скидки</h4>
          <p>Процент от стоимости или фиксированная сумма.</p>
        </div>
      </div>
      <div class="form-columns">
        <div>
          <label :for="`${prefix}-discount-type`">Вид скидки</label
          ><select
            :id="`${prefix}-discount-type`"
            v-model="terms.discount_type"
          >
            <option value="percent">Процент</option>
            <option value="fixed">Фиксированная сумма, ₽</option>
          </select>
        </div>
        <div>
          <label :for="`${prefix}-discount-value`">{{
            terms.discount_type === 'percent' ? 'Скидка, %' : 'Скидка, ₽'
          }}</label><input
            :id="`${prefix}-discount-value`"
            v-model="terms.value"
            inputmode="decimal"
            enterkeyhint="next"
            required
            maxlength="14"
          />
          <p class="field-help">
            {{
              terms.discount_type === 'percent'
                ? 'От 0,01 до 100 %.'
                : 'От 0,01 ₽.'
            }}
            Не больше двух знаков после запятой.
          </p>
        </div>
      </div>
    </section>
    <section
      class="terms-section"
      :aria-labelledby="`${prefix}-limits-heading`"
    >
      <div class="terms-section-heading">
        <span aria-hidden="true">2</span>
        <div>
          <h4 :id="`${prefix}-limits-heading`">Лимиты и посещения</h4>
          <p>Лимиты действуют на один купон, а не на весь шаблон.</p>
        </div>
      </div>
      <div
        class="limit-presets"
        role="group"
        aria-label="Быстрый выбор лимитов"
      >
        <button
          v-for="preset in limitPresets"
          :key="preset.title"
          type="button"
          :aria-pressed="
            terms.total_limit === preset.total &&
            terms.per_client_limit === preset.personal
          "
          @click="applyLimits(preset.total, preset.personal)"
        >
          <strong>{{ preset.title }}</strong>
          <span>{{ preset.hint }}</span>
        </button>
      </div>
      <p class="preset-help">
        Меняются только лимиты. Ниже можно задать свои значения.
      </p>
      <div class="form-columns">
        <div>
          <label :for="`${prefix}-total-mode`">Общий лимит</label
          ><select :id="`${prefix}-total-mode`" v-model="unlimitedTotal">
            <option :value="true">Без ограничения</option>
            <option :value="false">Указать количество</option></select
          ><template v-if="!unlimitedTotal"
            ><label :for="`${prefix}-total-limit`">Всего использований</label
            ><input
              :id="`${prefix}-total-limit`"
              v-model="terms.total_limit"
              type="number"
              inputmode="numeric"
              min="1"
              max="2147483647"
              step="1"
              required
          /></template>
        </div>
        <div>
          <label :for="`${prefix}-personal-mode`">На одного клиента</label
          ><select :id="`${prefix}-personal-mode`" v-model="unlimitedPersonal">
            <option :value="false">Указать количество</option>
            <option :value="true">Без ограничения</option></select
          ><template v-if="!unlimitedPersonal"
            ><label :for="`${prefix}-personal-limit`"
              >Использований на клиента</label
            ><input
              :id="`${prefix}-personal-limit`"
              v-model="terms.per_client_limit"
              type="number"
              inputmode="numeric"
              min="1"
              max="2147483647"
              step="1"
              required
          /></template>
        </div>
      </div>
      <label class="check-label"
        ><input v-model="terms.first_visit_only" type="checkbox" /><span
          >Только первое посещение специалиста</span
        ></label
      >
      <p v-if="terms.first_visit_only" class="terms-note">
        Первое посещение нужно будет подтвердить вручную при применении.
        Создание карточки клиента этого не подтверждает.
      </p>
    </section>
    <section
      class="terms-section"
      :aria-labelledby="`${prefix}-expiry-heading`"
    >
      <div class="terms-section-heading">
        <span aria-hidden="true">3</span>
        <div>
          <h4 :id="`${prefix}-expiry-heading`">Срок и ограничения</h4>
          <p>Эти условия увидит человек, которому передадут купон.</p>
        </div>
      </div>
      <label class="check-label"
        ><input v-model="timed" type="checkbox" /><span
          >Указать срок действия</span
        ></label
      ><template v-if="timed"
        ><label :for="`${prefix}-coupon-expiry`">Последний день действия</label
        ><input
          :id="`${prefix}-coupon-expiry`"
          v-model="terms.expires_on"
          type="date"
          required
        />
        <p class="field-help">
          До конца этого дня по Москве (UTC+3). Прошедшая дата создаст уже
          истекший купон.
        </p></template
      >
      <label :for="`${prefix}-coupon-restrictions`"
        >Ограничения по услугам (необязательно)</label
      ><textarea
        :id="`${prefix}-coupon-restrictions`"
        v-model="terms.restrictions"
        maxlength="2000"
        rows="4"
      />
      <p class="field-help">
        Этот текст виден по публичной ссылке. Не указывайте в нем данные
        клиентов.
      </p>
    </section>
  </div>
</template>
