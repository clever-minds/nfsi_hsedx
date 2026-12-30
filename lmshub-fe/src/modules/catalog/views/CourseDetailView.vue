<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { apiGet, assetUrl, errorMessage } from '@/lib/api';
import { fmtAngka, fmtDurasiMenit, fmtHarga } from '@/lib/format';
import { levelLabel } from '@/lib/labels';
import { useAuthStore } from '@/stores/auth';
import { useCheckout } from '@/composables/useCheckout';
import { getPaymentConfig, type GatewayOption } from '@/lib/payments';
import { currentLocale } from '@/i18n';
import { getLocalizedText, filterLessonHtml, splitLessonContent } from '@/lib/course-localization';
import { sanitizeHtml } from '@/lib/sanitize';
import Icon from '@/components/ui/Icon.vue';

interface Lesson { id: string; title: string; type: string; duration_minutes?: number | null; gratis_preview?: boolean }
interface Section { id: string; title: string; lesson_count?: number; lessons?: Lesson[] }
interface CourseDetail {
  id: string;
  title: string;
  summary?: string;
  description?: string | null;
  price: number;
  strike_price?: number | null;
  level?: string;
  language?: string;
  category_name?: string;
  total_duration_minutes?: number;
  rating_avg?: string | number;
  rating_count?: number;
  student_count?: number;
  instructor_id?: string;
  instructor_name?: string;
  instructor_foto?: string | null;
  instructor_bio?: string | null;
  instructor_keahlian?: string[] | null;
  instructor_rating?: string | null;
  instructor_rating_count?: number | null;
  instructor_total_siswa?: number | null;
  instructor_amount_kursus?: number | null;
  meta?: {
    thumbnail_url?: string;
    description_en?: string;
    description_hi?: string;
    summary_en?: string;
    summary_hi?: string;
    yang_dipelajari?: string[];
    persyaratan?: string[];
    cocok_untuk?: string[];
  } | null;
  promo_video_url?: string | null;
  curriculum_locked?: boolean;
  section_count?: number;
  lesson_count?: number;
  preview_lesson?: Lesson | null;
  kurikulum?: Section[];
}
/** Satu account tujuan transfer manual (master data `bank_accounts`). */
interface BankAccountOption {
  id: string;
  bank: string;
  account_number: string;
  account_name: string;
  branch?: string | null;
  is_primary?: boolean;
}

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const { t } = useI18n();
const course = ref<CourseDetail | null>(null);
const localizedTitle = computed(() => {
  if (!course.value) return '';
  const isHi = currentLocale() === 'hi';
  const meta = course.value.meta as Record<string, any> | undefined;
  if (isHi && meta?.title_hi && meta.title_hi.trim()) {
    return meta.title_hi;
  }
  if (!isHi && meta?.title_en && meta.title_en.trim()) {
    return meta.title_en;
  }
  const text = getLocalizedText(course.value.title);
  if (isHi && (!text || !text.trim())) {
    return meta?.title_en || course.value.title || '';
  }
  return text || meta?.title_en || course.value.title || '';
});

const localizedSummary = computed(() => {
  if (!course.value) return '';
  const isHi = currentLocale() === 'hi';
  const meta = course.value.meta as Record<string, any> | undefined;
  if (isHi && meta?.summary_hi && meta.summary_hi.trim()) {
    return meta.summary_hi;
  }
  if (!isHi && meta?.summary_en && meta.summary_en.trim()) {
    return meta.summary_en;
  }
  const text = getLocalizedText(course.value.summary);
  if (isHi && (!text || !text.trim())) {
    return meta?.summary_en || course.value.summary || '';
  }
  return text || meta?.summary_en || course.value.summary || '';
});

const localizedDescription = computed(() => {
  if (!course.value) return '';
  const isHi = currentLocale() === 'hi';
  const meta = course.value.meta as Record<string, any> | undefined;

  if (isHi && meta?.description_hi && meta.description_hi.trim()) {
    return meta.description_hi;
  }
  if (!isHi && meta?.description_en && meta.description_en.trim()) {
    return meta.description_en;
  }
  // Fallback to English if Hindi is not present in meta
  if (isHi && meta?.description_en && meta.description_en.trim()) {
    return meta.description_en;
  }

  const raw = course.value.description || '';
  if (raw.includes('[EN]') || raw.includes('[HI]')) {
    const { en, hi } = splitLessonContent(raw);
    if (isHi) {
      return (hi && hi.trim()) ? hi : (en || '');
    }
    return (en && en.trim()) ? en : (hi || '');
  }

  const filtered = filterLessonHtml(raw, isHi ? 'hi' : 'en');
  if (filtered && filtered.trim()) {
    return filtered;
  }
  return raw;
});
const error = ref('');
const { loading: buying, error: buyError, status, buy } = useCheckout();

const showMethodPanel = ref(false);
const gateways = ref<GatewayOption[]>([]);
const gatewayLoading = ref(false);
const showTransferPanel = ref(false);
const bankAccounts = ref<BankAccountOption[]>([]);
/** Rekening yang sedang dipilih pembeli — awalnya account primary. */
const selectedBankId = ref<string>('');
const bankConfig = computed<BankAccountOption | null>(
  () => bankAccounts.value.find((b) => b.id === selectedBankId.value) ?? bankAccounts.value[0] ?? null,
);
const bankConfigLoading = ref(false);
const bankConfigError = ref('');
const referensi = ref('');
const transferSukses = ref(false);

// Bila sudah ter-enroll, tombol beli diganti "start Belajar".
const enrolled = ref(false);

// Akordeon kurikulum: seksi pertama terbuka.
const openSections = ref<Set<string>>(new Set());
function toggleSection(id: string) {
  if (openSections.value.has(id)) openSections.value.delete(id);
  else openSections.value.add(id);
  openSections.value = new Set(openSections.value);
}

// Fitur Free Preview (1.5 Minute / 90 Seconds Limit)
const PREVIEW_MAX_SECONDS = 90; // 1.5 minutes preview limit
const previewContents = ref<any[]>([]);
const previewLoading = ref(false);
const previewError = ref('');
const previewExpired = ref(false);
const previewSecondsLeft = ref(PREVIEW_MAX_SECONDS);
const previewVideoEl = ref<HTMLVideoElement | null>(null);
const previewLessonId = ref<string>('');
let previewInterval: any = null;

function getPreviewStorageKeys(lessonId?: string) {
  const lid = lessonId || previewLessonId.value || 'preview_active';
  const cid = (course.value as any)?.id || (route.params.slug as string) || 'course';
  return {
    completedKey: `lmshub_preview_done_${cid}_${lid}`,
    timeKey: `lmshub_preview_time_${cid}_${lid}`,
  };
}

function savePreviewProgress() {
  const { timeKey } = getPreviewStorageKeys();
  try {
    localStorage.setItem(timeKey, previewSecondsLeft.value.toString());
  } catch {}
}

function onPreviewExpired() {
  previewExpired.value = true;
  previewSecondsLeft.value = 0;
  stopPreviewTimer();
  const { completedKey, timeKey } = getPreviewStorageKeys();
  try {
    localStorage.setItem(completedKey, 'true');
    localStorage.setItem(timeKey, '0');
  } catch {}
  if (previewVideoEl.value) {
    previewVideoEl.value.pause();
  }
}

function startPreviewTimer() {
  if (previewInterval) return;
  if (previewExpired.value || previewSecondsLeft.value <= 0) return;

  previewInterval = setInterval(() => {
    // Stop countdown if video element is paused!
    if (previewVideoEl.value && previewVideoEl.value.paused) {
      return;
    }
    if (previewSecondsLeft.value > 0) {
      previewSecondsLeft.value--;
      savePreviewProgress();
      if (previewSecondsLeft.value <= 0) {
        onPreviewExpired();
      }
    }
  }, 1000);
}

function stopPreviewTimer() {
  if (previewInterval) {
    clearInterval(previewInterval);
    previewInterval = null;
  }
}

function onVideoPlay() {
  startPreviewTimer();
}

function onVideoPause() {
  stopPreviewTimer();
}

function onVideoLoadedMetadata(e: Event) {
  const v = e.target as HTMLVideoElement;
  if (!v) return;
  if (previewSecondsLeft.value < PREVIEW_MAX_SECONDS && previewSecondsLeft.value > 0) {
    const resumeTime = PREVIEW_MAX_SECONDS - previewSecondsLeft.value;
    if (v.duration && resumeTime < v.duration) {
      v.currentTime = resumeTime;
    }
  }
}

function onVideoTimeUpdate(e: Event) {
  const v = e.target as HTMLVideoElement;
  if (!v) return;

  if (v.currentTime >= PREVIEW_MAX_SECONDS) {
    onPreviewExpired();
    return;
  }

  const calculatedLeft = Math.max(0, Math.ceil(PREVIEW_MAX_SECONDS - v.currentTime));
  previewSecondsLeft.value = Math.min(previewSecondsLeft.value, calculatedLeft);
  savePreviewProgress();

  if (previewSecondsLeft.value <= 0) {
    onPreviewExpired();
  }
}

function onVideoEnded() {
  onPreviewExpired();
}

function formatPreviewTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function buyFromPreview() {
  closePreview();
  if (!auth.isAuthenticated) {
    router.push({ path: '/register', query: { redirect: route.fullPath } });
  } else {
    openMethodPanel();
  }
}

const previewLang = computed<'en' | 'hi'>(() => (currentLocale() === 'hi' ? 'hi' : 'en'));

watch(() => currentLocale(), () => {
  const v = previewVideoEl.value;
  if (!v) return;
  const prevTime = v.currentTime;
  const wasPlaying = !v.paused;

  nextTick(() => {
    const newV = previewVideoEl.value;
    if (newV) {
      newV.currentTime = prevTime;
      if (wasPlaying) {
        newV.play().catch(() => {});
      }
    }
  });
});

const previewActiveItem = computed(() => {
  if (!previewContents.value || previewContents.value.length === 0) return null;
  const lang = previewLang.value;

  if (lang === 'hi') {
    const hiVideo = previewContents.value.find((c) => c.type === 'video' && c.url && (c.language === 'hi' || c.language === 'all'));
    if (hiVideo) return hiVideo;
    const hiContent = previewContents.value.find((c) => c.language === 'hi' || c.language === 'all');
    if (hiContent) return hiContent;
  } else {
    const enVideo = previewContents.value.find((c) => c.type === 'video' && c.url && (c.language === 'en' || c.language === 'all'));
    if (enVideo) return enVideo;
    const enContent = previewContents.value.find((c) => c.language === 'en' || c.language === 'all');
    if (enContent) return enContent;
  }

  // Fallback: any video with url
  const anyVideo = previewContents.value.find((c) => c.type === 'video' && c.url);
  if (anyVideo) return anyVideo;

  return previewContents.value[0];
});

const hasPromoVideo = computed(() =>
  Boolean(course.value?.promo_video_url || (course.value?.meta as any)?.promo_video_url),
);

const singlePreviewLesson = computed<Lesson | null>(() => {
  if (hasPromoVideo.value) return null;
  if (course.value?.preview_lesson) return course.value.preview_lesson;
  const allLessons = (course.value?.kurikulum ?? []).flatMap((s) => s.lessons ?? []);
  return allLessons.find((l) => l.gratis_preview) ?? null;
});

function isSinglePreviewLesson(lesson: Lesson): boolean {
  return Boolean(singlePreviewLesson.value && singlePreviewLesson.value.id === lesson.id);
}

function pdfViewerUrl(url?: string | null): string {
  if (!url) return '';
  const resolved = assetUrl(url);
  return resolved.includes('#') ? resolved : `${resolved}#toolbar=0&navpanes=0&scrollbar=0`;
}

async function openPreview(lesson: Lesson) {
  if (!isSinglePreviewLesson(lesson)) return;
  previewLessonId.value = lesson.id;
  const { completedKey, timeKey } = getPreviewStorageKeys(lesson.id);

  // If already expired in past, immediately show preview ended overlay!
  if (localStorage.getItem(completedKey) === 'true') {
    previewContents.value = [{ type: 'video', url: '' }];
    previewExpired.value = true;
    previewSecondsLeft.value = 0;
    return;
  }

  // Restore remaining time
  const savedSec = localStorage.getItem(timeKey);
  if (savedSec !== null) {
    const sec = parseInt(savedSec, 10);
    if (sec <= 0) {
      previewContents.value = [{ type: 'video', url: '' }];
      previewExpired.value = true;
      previewSecondsLeft.value = 0;
      return;
    }
    previewSecondsLeft.value = sec;
  } else {
    previewSecondsLeft.value = PREVIEW_MAX_SECONDS;
  }

  previewLoading.value = true;
  previewError.value = '';
  previewExpired.value = false;
  try {
    const res = await apiGet<any[]>(`/courses/public/${route.params.slug}/preview/${lesson.id}`);
    if (res && res.length > 0) {
      previewContents.value = res;
    } else {
      previewError.value = t('catalog.detail.noPreviewContent', 'No content available for preview.');
    }
  } catch (e) {
    previewError.value = errorMessage(e, t('catalog.detail.previewFailed', 'Could not load preview.'));
  } finally {
    previewLoading.value = false;
  }
}

function closePreview() {
  stopPreviewTimer();
  if (previewVideoEl.value) {
    previewVideoEl.value.pause();
  }
  previewContents.value = [];
  previewError.value = '';
}

function openHeroPreview() {
  const promoUrl = (course.value as any)?.promo_video_url || (course.value?.meta as any)?.promo_video_url;
  if (promoUrl) {
    previewLessonId.value = 'hero_promo';
    const { completedKey, timeKey } = getPreviewStorageKeys('hero_promo');
    if (localStorage.getItem(completedKey) === 'true') {
      previewContents.value = [{ type: 'video', url: promoUrl }];
      previewExpired.value = true;
      previewSecondsLeft.value = 0;
      return;
    }
    const savedSec = localStorage.getItem(timeKey);
    const sec = savedSec !== null ? parseInt(savedSec, 10) : PREVIEW_MAX_SECONDS;
    if (sec <= 0) {
      previewContents.value = [{ type: 'video', url: promoUrl }];
      previewExpired.value = true;
      previewSecondsLeft.value = 0;
      return;
    }
    previewSecondsLeft.value = sec;
    previewContents.value = [{
      type: 'video',
      url: promoUrl,
    }];
    return;
  }
  const target = singlePreviewLesson.value;
  if (target) {
    openPreview(target);
  }
}

function youtubeEmbed(url?: string): string | null {
  if (!url) return null;
  const m = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
  return m ? `https://www.youtube.com/embed/${m[1]}?autoplay=1&end=90&rel=0&enablejsapi=1` : null;
}

onUnmounted(() => {
  stopPreviewTimer();
});

const totalLesson = computed(() => {
  const fromKurikulum = (course.value?.kurikulum ?? []).reduce((a, s) => a + (s.lessons?.length ?? 0), 0);
  return fromKurikulum > 0 ? fromKurikulum : Number(course.value?.lesson_count ?? 0);
});
const totalSections = computed(() => {
  const fromKurikulum = (course.value?.kurikulum ?? []).length;
  return fromKurikulum > 0 ? fromKurikulum : Number(course.value?.section_count ?? 0);
});
const totalJam = computed(() => fmtDurasiMenit(course.value?.total_duration_minutes ?? 0));
const discount = computed(() => {
  const h = Number(course.value?.price ?? 0);
  const c = Number(course.value?.strike_price ?? 0);
  return c > h && h > 0 ? Math.round(((c - h) / c) * 100) : 0;
});
const inisialInstruktur = computed(() =>
  (course.value?.instructor_name ?? '?').split(' ').slice(0, 2).map((w) => w[0]).join('').toUpperCase(),
);
const bintang = computed(() => Math.round(Number(course.value?.rating_avg ?? 0)));

onMounted(async () => {
  try {
    course.value = await apiGet<CourseDetail>(`/courses/public/${route.params.slug}`);
    if (course.value?.kurikulum?.[0]) openSections.value = new Set([course.value.kurikulum[0].id]);
    if (auth.isAuthenticated && course.value) {
      const { apiGetFull } = await import('@/lib/api');
      const res = await apiGetFull<Array<{ course_id: string; status: string }>>('/enrollments', {
        'filter[course_id]': course.value.id,
      }).catch(() => null);
      enrolled.value = !!res?.data?.some(
        (e) => e.course_id === course.value!.id && ['registered', 'active', 'completed'].includes(e.status),
      );
    }
  } catch (e) {
    error.value = errorMessage(e, t('catalog.detail.notFound'));
  }
});

async function openMethodPanel() {
  buyError.value = '';

  // Course gratis no punya apa pun untuk dipilih. Menawarkan register method
  // payment untuk invoice nol hanya membingungkan, dan channel gateway-nya
  // memang menolak order bernilai nol.
  if (Number(course.value?.price ?? 0) === 0) {
    const ok = await buy([{ item_type: 'course', course_id: course.value!.id }]);
    if (ok) {
      enrolled.value = true;
      router.push('/d/learn');
    }
    return;
  }

  showMethodPanel.value = true;

  // Gateway yang ditawarkan ditentukan server: hanya yang punya kredensial DAN
  // mendukung mata uang toko. Jangan pernah menebaknya di klien.
  if (!gateways.value.length) {
    gatewayLoading.value = true;
    try {
      gateways.value = (await getPaymentConfig()).providers;
    } catch {
      // register kosong: pembeli masih bisa memakai transfer bank manual.
      gateways.value = [];
    } finally {
      gatewayLoading.value = false;
    }
  }
}
function closeMethodPanel() {
  showMethodPanel.value = false;
}

async function bayarGateway(providerId: string) {
  if (!course.value) return;
  const ok = await buy([{ item_type: 'course', course_id: course.value.id }], { method: providerId });
  // Gateway hosted mengalihkan browser; no ada yang perlu dilakukan di sini.
  if (ok && status.value === 'sukses') {
    showMethodPanel.value = false;
    router.push('/d/learn');
  }
}

async function openTransferPanel() {
  if (!course.value) return;
  showMethodPanel.value = false;
  showTransferPanel.value = true;
  transferSukses.value = false;
  referensi.value = '';
  if (!bankAccounts.value.length) {
    bankConfigLoading.value = true;
    bankConfigError.value = '';
    try {
      const cfg = await apiGet<{
        bank_accounts?: BankAccountOption[];
        bank_transfer: Omit<BankAccountOption, 'id'> | null;
      }>('/orders/payment-config');
      // `bank_accounts` adalah bentuk baru; `bank_transfer` dipertahankan backend
      // sebagai satu account untuk klien lama, jadi dipakai sebagai cadangan.
      const register = cfg.bank_accounts?.length
        ? cfg.bank_accounts
        : cfg.bank_transfer
          ? [{ id: 'default', ...cfg.bank_transfer }]
          : [];
      bankAccounts.value = register;
      selectedBankId.value = (register.find((b) => b.is_primary) ?? register[0])?.id ?? '';
      if (!register.length) bankConfigError.value = t('catalog.detail.pay.noBankAccount');
    } catch (e) {
      bankConfigError.value = errorMessage(e, t('catalog.detail.pay.loadBankFailed'));
    } finally {
      bankConfigLoading.value = false;
    }
  }
}
function closeTransferPanel() {
  showTransferPanel.value = false;
}

async function beliTransfer() {
  if (!course.value) return;
  const ok = await buy([{ item_type: 'course', course_id: course.value.id }], {
    method: 'transfer',
    referensi: referensi.value,
  });
  if (ok) transferSukses.value = true;
}

async function bagikan() {
  try {
    if (navigator.share) await navigator.share({ title: course.value?.title, url: location.href });
    else {
      await navigator.clipboard.writeText(location.href);
      alert(t('catalog.detail.linkCopied'));
    }
  } catch {
    /* dibatalkan user */
  }
}

const TERMASUK = computed(() => [
  { icon: 'play-circle', text: t('catalog.detail.inc.video', { duration: totalJam.value }) },
  { icon: 'file-text', text: t('catalog.detail.inc.lessons', { n: fmtAngka(totalLesson.value) }) },
  { icon: 'clock', text: t('catalog.detail.inc.lifetime') },
  { icon: 'smartphone', text: t('catalog.detail.inc.devices') },
  { icon: 'check-square', text: t('catalog.detail.inc.quiz') },
  { icon: 'award', text: t('catalog.detail.inc.certificate') },
]);
</script>

<template>
  <div>
    <!-- Breadcrumb hero -->
    <section class="bg-gradient-to-r from-brand-50 via-white to-sky-50">
      <div class="mx-auto max-w-7xl px-4 py-10 text-center">
        <h1 class="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">{{ t('catalog.detail.title') }}</h1>
        <nav class="mt-3 flex items-center justify-center gap-2 text-sm text-slate-500">
          <RouterLink to="/" class="transition hover:text-brand-500">{{ t('nav.public.home') }}</RouterLink>
          <span class="h-1 w-4 rounded bg-brand-400"></span>
          <RouterLink to="/courses" class="transition hover:text-brand-500">{{ t('nav.public.courses') }}</RouterLink>
          <span class="h-1 w-4 rounded bg-brand-400"></span>
          <span class="max-w-[14rem] truncate text-slate-700">{{ localizedTitle || '…' }}</span>
        </nav>
      </div>
    </section>

    <div class="mx-auto max-w-7xl px-4 py-8">
      <p v-if="error" class="card rounded-xl p-10 text-center text-slate-400">{{ error }}</p>

      <template v-else-if="course">
        <!-- ── Kartu header course ─────────────────────────────────── -->
        <div class="card grid gap-6 rounded-2xl p-5 md:grid-cols-[minmax(0,22rem),1fr] md:p-6">
          <div
            class="relative overflow-hidden rounded-xl cursor-pointer group"
            @click="openHeroPreview"
            :title="t('catalog.detail.preview', 'Preview')"
          >
            <img
              v-if="course.meta?.thumbnail_url"
              :src="assetUrl(course.meta.thumbnail_url)"
              :alt="localizedTitle"
              class="h-52 w-full object-cover md:h-full transition duration-300 group-hover:scale-105"
            />
            <div v-else class="grid h-52 place-items-center bg-gradient-to-br from-brand-400 to-brand-600 md:h-full">
              <Icon name="play-circle" :size="52" class="text-white/80" />
            </div>
            <span class="absolute inset-0 grid place-items-center bg-black/10 transition group-hover:bg-black/25">
              <span class="grid h-14 w-14 place-items-center rounded-full bg-white/95 text-brand-500 shadow-xl transition transform group-hover:scale-110">
                <Icon name="play-circle" :size="32" />
              </span>
            </span>
          </div>

          <div class="flex flex-col">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <h2 class="max-w-2xl text-2xl font-extrabold leading-snug text-slate-900">{{ localizedTitle }}</h2>
              <span v-if="course.category_name" class="rounded-full bg-accent-400 px-3 py-1 text-xs font-bold text-white">
                {{ course.category_name }}
              </span>
            </div>
            <p class="mt-2 max-w-2xl text-sm leading-relaxed text-slate-500">{{ localizedSummary }}</p>

            <div class="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-600">
              <span class="flex items-center gap-1.5">
                <Icon name="book-open" :size="15" class="text-brand-500" />
                {{ t('catalog.detail.lessonsPlus', { n: fmtAngka(totalLesson) }) }}
              </span>
              <span class="flex items-center gap-1.5"><Icon name="clock" :size="15" class="text-accent-500" /> {{ totalJam }}</span>
              <span class="flex items-center gap-1.5">
                <Icon name="users" :size="15" class="text-emerald-500" />
                {{ t('catalog.detail.studentsEnrolled', { n: fmtAngka(course.student_count ?? 0) }) }}
              </span>
              <span class="flex items-center gap-1.5">
                <Icon name="bar-chart" :size="15" class="text-sky-500" />
                {{ t('catalog.detail.levelPrefix', { level: levelLabel(course.level) }) }}
              </span>
            </div>

            <div class="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
              <RouterLink v-if="false" :to="course?.instructor_id ? `/instructors/${course?.instructor_id}` : '#'" class="group flex items-center gap-3">
                <span class="grid h-11 w-11 place-items-center overflow-hidden rounded-full bg-brand-100 text-sm font-bold text-brand-600">
                  <img v-if="course?.instructor_foto" :src="assetUrl(course?.instructor_foto)" :alt="course?.instructor_name" class="h-full w-full object-cover" />
                  <template v-else>{{ inisialInstruktur }}</template>
                </span>
                <span>
                  <span class="block text-sm font-semibold text-slate-900 group-hover:text-brand-500">{{ course?.instructor_name }}</span>
                  <span class="block text-xs text-slate-400">{{ t('catalog.detail.instructor') }}</span>
                </span>
              </RouterLink>
              <span class="flex items-center gap-1.5">
                <span class="flex">
                  <Icon v-for="i in 5" :key="i" name="star" :size="15" :class="i <= bintang ? 'fill-accent-400 text-accent-400' : 'text-slate-300'" />
                </span>
                <span class="num text-sm font-semibold text-slate-700">{{ Number(course?.rating_avg ?? 0).toFixed(1) }}</span>
                <span class="num text-xs text-slate-400">({{ fmtAngka(course?.rating_count ?? 0) }})</span>
              </span>
            </div>
          </div>
        </div>

        <!-- ── Konten + sidebar ────────────────────────────────────── -->
        <div class="mt-8 grid gap-8 lg:grid-cols-[1fr,20rem]">
          <div class="min-w-0 space-y-6">
            <!-- Overview -->
            <div class="card rounded-2xl p-6">
              <h3 class="text-lg font-bold text-slate-900">{{ t('catalog.detail.overview') }}</h3>
              <h4 class="mt-4 text-sm font-semibold text-slate-800">{{ t('catalog.detail.description') }}</h4>
              <div v-if="localizedDescription" class="mt-2 text-sm leading-relaxed text-slate-600 prose prose-slate max-w-none" v-html="sanitizeHtml(localizedDescription)"></div>
              <div v-else class="mt-2 space-y-3 text-sm leading-relaxed text-slate-600">
                <p v-for="(par, i) in (localizedSummary || '').split('\n\n')" :key="i">{{ par }}</p>
              </div>

              <template v-if="course.meta?.yang_dipelajari?.length">
                <h4 class="mt-6 text-sm font-semibold text-slate-800">{{ t('catalog.detail.whatYouLearn') }}</h4>
                <ul class="mt-2 grid gap-2 sm:grid-cols-2">
                  <li v-for="(y, i) in course.meta.yang_dipelajari" :key="i" class="flex items-start gap-2 text-sm text-slate-600">
                    <Icon name="check" :size="15" class="mt-0.5 shrink-0 text-emerald-500" /> {{ getLocalizedText(y) }}
                  </li>
                </ul>
              </template>

              <template v-if="course.meta?.persyaratan?.length">
                <h4 class="mt-6 text-sm font-semibold text-slate-800">{{ t('catalog.detail.requirements') }}</h4>
                <ul class="mt-2 space-y-1.5">
                  <li v-for="(p, i) in course.meta.persyaratan" :key="i" class="flex items-start gap-2 text-sm text-slate-600">
                    <span class="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-400"></span> {{ getLocalizedText(p) }}
                  </li>
                </ul>
              </template>

              <template v-if="course.meta?.cocok_untuk?.length">
                <h4 class="mt-6 text-sm font-semibold text-slate-800">{{ t('catalog.detail.suitableFor') }}</h4>
                <ul class="mt-2 space-y-1.5">
                  <li v-for="(c2, i) in course.meta.cocok_untuk" :key="i" class="flex items-start gap-2 text-sm text-slate-600">
                    <Icon name="target" :size="15" class="mt-0.5 shrink-0 text-sky-500" /> {{ getLocalizedText(c2) }}
                  </li>
                </ul>
              </template>
            </div>

            <!-- Konten course (akordeon) -->
            <div class="card rounded-2xl p-6">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h3 class="text-lg font-bold text-slate-900">{{ t('catalog.detail.courseContent') }}</h3>
                <span class="text-sm text-slate-500">
                  {{ t('catalog.detail.lessonsCount', { n: fmtAngka(totalLesson) }) }} ·
                  <span class="font-semibold text-brand-500">{{ totalJam }}</span>
                </span>
              </div>
              <div v-if="course.curriculum_locked || !auth.isAuthenticated" class="mt-4 space-y-2.5">
                <div
                  v-for="s in course.kurikulum || []"
                  :key="s.id"
                  class="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3.5 text-sm font-semibold text-slate-800"
                >
                  <span class="flex min-w-0 items-center gap-2.5">
                    <Icon name="lock" :size="15" class="shrink-0 text-slate-400" />
                    <span class="truncate">{{ getLocalizedText(s.title) }}</span>
                  </span>
                  <span v-if="s.lesson_count" class="shrink-0 text-xs font-normal text-slate-500">
                    {{ fmtAngka(s.lesson_count) }} {{ t('catalog.detail.lessonsShort', 'lessons') }}
                  </span>
                </div>
                <div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-4 py-3.5">
                  <span class="text-xs text-slate-600">
                    {{ currentLocale() === 'hi' ? 'मॉड्यूल के अंदर के लेसन देखने के लिए लॉगिन करें' : 'Login to view lessons inside each module' }}
                  </span>
                  <div class="flex items-center gap-2">
                    <button
                      v-if="hasPromoVideo || singlePreviewLesson"
                      type="button"
                      class="btn-outline rounded-full px-4 py-1.5 text-xs"
                      @click="openHeroPreview"
                    >
                      <Icon name="play-circle" :size="13" />
                      {{ t('catalog.detail.preview', 'Preview') }}
                    </button>
                    <RouterLink :to="{ path: '/login', query: { redirect: route.fullPath } }" class="btn-primary rounded-full px-4 py-1.5 text-xs">
                      {{ currentLocale() === 'hi' ? 'लॉगिन करें' : 'Login' }}
                    </RouterLink>
                  </div>
                </div>
              </div>
              <div v-else class="mt-4 space-y-3">
                <div v-for="s in course.kurikulum || []" :key="s.id" class="overflow-hidden rounded-xl border border-slate-200">
                  <button
                    class="flex w-full items-center justify-between gap-2 bg-slate-50 px-4 py-3.5 text-start text-sm font-semibold text-slate-800 transition hover:bg-slate-100"
                    @click="toggleSection(s.id)"
                  >
                    {{ getLocalizedText(s.title) }}
                    <Icon name="chevron-down" :size="16" class="shrink-0 text-slate-400 transition-transform" :class="openSections.has(s.id) ? 'rotate-180' : ''" />
                  </button>
                  <div v-if="openSections.has(s.id)" class="divide-y divide-slate-100">
                    <component
                      :is="isSinglePreviewLesson(l) ? 'button' : 'div'"
                      v-for="l in s.lessons || []"
                      :key="l.id"
                      class="flex w-full items-center gap-3 px-4 py-3 text-sm"
                      :class="isSinglePreviewLesson(l) ? 'hover:bg-slate-50 text-left transition cursor-pointer' : ''"
                      @click="isSinglePreviewLesson(l) ? openPreview(l) : null"
                    >
                      <Icon :name="isSinglePreviewLesson(l) ? 'play-circle' : 'lock'" :size="16" class="shrink-0" :class="isSinglePreviewLesson(l) ? 'text-brand-400' : 'text-slate-300'" />
                      <span class="min-w-0 flex-1 truncate text-slate-700">{{ getLocalizedText(l.title) }}</span>
                      <span v-if="isSinglePreviewLesson(l)" class="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-600">
                        {{ t('catalog.detail.preview') }}
                      </span>
                      <span v-if="l.duration_minutes" class="shrink-0 text-xs text-slate-400">
                        {{ fmtAngka(l.duration_minutes) }} {{ t('catalog.detail.minShort') }}
                      </span>
                    </component>
                  </div>
                </div>
              </div>
            </div>

            <!-- Tentang instructor -->
            <div v-if="false" class="card rounded-2xl p-6">
              <h3 class="text-lg font-bold text-slate-900">{{ t('catalog.detail.aboutInstructor') }}</h3>
              <div class="mt-4 flex flex-wrap items-center justify-between gap-3">
                <RouterLink :to="course?.instructor_id ? `/instructors/${course?.instructor_id}` : '#'" class="group flex items-center gap-3">
                  <span class="grid h-14 w-14 place-items-center overflow-hidden rounded-full bg-brand-100 text-lg font-bold text-brand-600">
                    <img v-if="course?.instructor_foto" :src="assetUrl(course?.instructor_foto)" :alt="course?.instructor_name" class="h-full w-full object-cover" />
                    <template v-else>{{ inisialInstruktur }}</template>
                  </span>
                  <span>
                    <span class="block font-bold text-slate-900 group-hover:text-brand-500">{{ course?.instructor_name }}</span>
                    <span class="block text-xs text-slate-400">
                      {{ (course?.instructor_keahlian ?? []).slice(0, 3).join(' · ') || t('catalog.instructors.defaultRole') }}
                    </span>
                  </span>
                </RouterLink>
                <span class="flex items-center gap-1 text-sm">
                  <Icon name="star" :size="15" class="fill-accent-400 text-accent-400" />
                  <span class="num font-semibold text-slate-700">{{ Number(course?.instructor_rating ?? 0).toFixed(1) }}</span>
                  <span class="text-xs text-slate-400">
                    ({{ t('catalog.instructors.reviewsCount', { n: fmtAngka(course?.instructor_rating_count ?? 0) }) }})
                  </span>
                </span>
              </div>
              <div class="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-y border-slate-100 py-3 text-sm text-slate-600">
                <span class="flex items-center gap-1.5">
                  <Icon name="play-circle" :size="15" class="text-brand-500" />
                  {{ t('catalog.detail.instructorCourses', { n: fmtAngka(course?.instructor_amount_kursus ?? 0) }) }}
                </span>
                <span class="flex items-center gap-1.5">
                  <Icon name="users" :size="15" class="text-emerald-500" />
                  {{ t('catalog.detail.instructorStudents', { n: fmtAngka(course?.instructor_total_siswa ?? 0) }) }}
                </span>
              </div>
              <p class="mt-4 text-sm leading-relaxed text-slate-600">{{ course?.instructor_bio || t('catalog.detail.defaultBio') }}</p>
              <div v-if="course?.instructor_keahlian?.length" class="mt-4">
                <h4 class="text-sm font-semibold text-slate-800">{{ t('catalog.detail.expertise') }}</h4>
                <div class="mt-2 flex flex-wrap gap-2">
                  <span v-for="k in course?.instructor_keahlian" :key="k" class="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">{{ k }}</span>
                </div>
              </div>
              <RouterLink
                v-if="course?.instructor_id"
                :to="`/instructors/${course?.instructor_id}`"
                class="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-brand-500 hover:underline"
              >
                {{ t('catalog.detail.viewFullProfile') }} <Icon name="arrow-right" :size="13" class="rtl-flip" />
              </RouterLink>
            </div>
          </div>

          <!-- ── Sidebar ─────────────────────────────────────────────── -->
          <aside class="space-y-5 sticky top-20 self-start">
            <div class="card rounded-2xl p-5">
              <div class="flex items-baseline justify-between">
                <span class="text-3xl font-extrabold" :class="Number(course.price) > 0 ? 'text-slate-900' : 'text-emerald-500'">
                  {{ fmtHarga(course.price) }}
                </span>
                <span v-if="discount" class="text-sm text-slate-400">
                  <span class="line-through">{{ fmtHarga(course.strike_price!) }}</span> · {{ t('catalog.detail.off', { n: discount }) }}
                </span>
              </div>

              <div class="mt-4 grid grid-cols-2 gap-2">
                <button class="btn-outline justify-center rounded-full py-2 text-xs">
                  <Icon name="heart" :size="14" /> {{ t('catalog.detail.wishlist') }}
                </button>
                <button class="btn-outline justify-center rounded-full py-2 text-xs" @click="bagikan">
                  <Icon name="share-2" :size="14" /> {{ t('common.action.share') }}
                </button>
              </div>

              <template v-if="enrolled">
                <RouterLink :to="`/d/learn/${course.id}`" class="btn-primary mt-3 block w-full rounded-full py-3 text-center">
                  {{ t('catalog.detail.startLearning') }}
                </RouterLink>
                <p class="mt-2 text-center text-xs text-emerald-600">{{ t('catalog.detail.alreadyEnrolled') }}</p>
              </template>
              <template v-else-if="auth.isAuthenticated">
                <button class="btn-primary mt-3 w-full rounded-full py-3" :disabled="buying" @click="openMethodPanel">
                  {{ buying ? t('catalog.detail.processing') : t('catalog.detail.enrollNow') }}
                </button>
                <p v-if="buyError" class="mt-2 text-xs text-rose-600">{{ buyError }}</p>
              </template>
              <RouterLink v-else to="/register" class="btn-primary mt-3 block w-full rounded-full py-3 text-center">
                {{ t('catalog.detail.registerAndStart') }}
              </RouterLink>

              <!-- Termasuk -->
              <div class="mt-6 border-t border-slate-100 pt-4">
                <h4 class="text-sm font-bold text-slate-900">{{ t('catalog.detail.included') }}</h4>
                <ul class="mt-3 space-y-2.5">
                  <li v-for="inc in TERMASUK" :key="inc.text" class="flex items-center gap-2.5 text-sm text-slate-600">
                    <Icon :name="inc.icon" :size="15" class="shrink-0 text-brand-400" /> {{ inc.text }}
                  </li>
                </ul>
              </div>
            </div>

            <!-- Fitur course -->
            <div class="card rounded-2xl p-5">
              <h4 class="text-sm font-bold text-slate-900">{{ t('catalog.detail.features') }}</h4>
              <ul class="mt-3 space-y-2.5 text-sm text-slate-600">
                <li class="flex items-center gap-2.5">
                  <Icon name="users" :size="15" class="shrink-0 text-indigo-500" />
                  {{ t('catalog.detail.feat.enrolled', { n: fmtAngka(course.student_count ?? 0) }) }}
                </li>
                <li class="flex items-center gap-2.5">
                  <Icon name="clock" :size="15" class="shrink-0 text-accent-500" />
                  {{ t('catalog.detail.feat.duration', { value: totalJam }) }}
                </li>
                <li class="flex items-center gap-2.5">
                  <Icon name="layers" :size="15" class="shrink-0 text-sky-500" />
                  {{ t('catalog.detail.feat.chapters', { n: fmtAngka(totalSections) }) }}
                </li>
                <li class="flex items-center gap-2.5">
                  <Icon name="play-circle" :size="15" class="shrink-0 text-brand-500" />
                  {{ t('catalog.detail.feat.video', { n: fmtAngka(totalLesson) }) }}
                </li>
                <li class="flex items-center gap-2.5">
                  <Icon name="bar-chart" :size="15" class="shrink-0 text-emerald-500" />
                  {{ t('catalog.detail.feat.level', { value: levelLabel(course.level) }) }}
                </li>
                <li class="flex items-center gap-2.5">
                  <Icon name="globe" :size="15" class="shrink-0 text-slate-400" />
                  {{ t('catalog.detail.feat.language', { value: (course.language || 'ID').toUpperCase() }) }}
                </li>
              </ul>
            </div>
          </aside>
        </div>
      </template>

      <!-- skeleton -->
      <div v-else class="card h-72 animate-pulse rounded-2xl bg-slate-100"></div>
    </div>

    <!-- Panel pemilihan method payment -->
    <div v-if="showMethodPanel" class="fixed inset-0 z-40 grid place-items-center bg-slate-900/40 p-4">
      <div class="card w-full max-w-md rounded-2xl p-5">
        <h3 class="text-lg font-bold text-slate-900">{{ t('catalog.detail.pay.title') }}</h3>
        <p class="mt-1 text-sm text-slate-500">
          {{ course?.title }} — {{ course ? fmtHarga(course.price) : '' }}
        </p>
        <div v-if="buyError" class="mt-3 alert-error">{{ buyError }}</div>
        <div class="mt-4 space-y-3">
          <p v-if="gatewayLoading" class="text-sm text-slate-400">{{ t('catalog.detail.pay.loadingMethods') }}</p>

          <button
            v-for="(g, i) in gateways"
            :key="g.id"
            :class="i === 0 ? 'btn-primary' : 'btn-outline'"
            class="w-full rounded-full"
            :disabled="buying"
            @click="bayarGateway(g.id)"
          >
            {{ buying ? t('catalog.detail.processing') : t('catalog.detail.pay.payWith', { gateway: g.label }) }}
          </button>

          <button class="btn-outline w-full rounded-full" :disabled="buying" @click="openTransferPanel">
            {{ t('catalog.detail.pay.transfer') }}
          </button>
        </div>
        <button class="mt-4 w-full text-center text-sm text-slate-400 hover:text-slate-600" @click="closeMethodPanel">
          {{ t('common.action.cancel') }}
        </button>
      </div>
    </div>

    <!-- Panel transfer bank manual -->
    <div v-if="showTransferPanel" class="fixed inset-0 z-40 grid place-items-center bg-slate-900/40 p-4">
      <div class="card w-full max-w-md rounded-2xl p-5">
        <h3 class="text-lg font-bold text-slate-900">{{ t('catalog.detail.pay.transferTitle') }}</h3>

        <template v-if="transferSukses">
          <div class="mt-3 alert-success">
            {{ t('catalog.detail.pay.success') }}
          </div>
          <button class="btn-primary mt-4 w-full rounded-full" @click="closeTransferPanel">{{ t('common.action.close') }}</button>
        </template>
        <template v-else>
          <div v-if="bankConfigLoading" class="mt-3 text-sm text-slate-400">{{ t('catalog.detail.pay.loadingBank') }}</div>
          <div v-else-if="bankConfigError" class="mt-3 alert-error">{{ bankConfigError }}</div>
          <template v-else-if="bankConfig">
            <!-- Lebih from satu account active: biarkan pembeli memilih tujuan transfer. -->
            <div v-if="bankAccounts.length > 1" class="mt-3">
              <label class="label">{{ t('catalog.detail.pay.chooseAccount') }}</label>
              <select v-model="selectedBankId" class="input">
                <option v-for="b in bankAccounts" :key="b.id" :value="b.id">
                  {{ b.bank }} — {{ b.account_number }}
                </option>
              </select>
            </div>

            <div class="mt-3 rounded-lg bg-brand-50 p-3 text-sm text-brand-900">
              <div class="flex justify-between">
                <span>{{ t('catalog.detail.pay.bank') }}</span>
                <span class="font-medium">{{ bankConfig.bank }}</span>
              </div>
              <div class="flex justify-between">
                <span>{{ t('catalog.detail.pay.accountNumber') }}</span>
                <span class="num font-medium">{{ bankConfig.account_number }}</span>
              </div>
              <div class="flex justify-between">
                <span>{{ t('catalog.detail.pay.accountName') }}</span>
                <span class="font-medium">{{ bankConfig.account_name }}</span>
              </div>
              <div v-if="bankConfig.branch" class="flex justify-between">
                <span>{{ t('catalog.detail.pay.branch') }}</span>
                <span class="font-medium">{{ bankConfig.branch }}</span>
              </div>
            </div>
          </template>
          <p class="mt-3 text-xs text-slate-500">
            {{ t('catalog.detail.pay.hint', { amount: course ? fmtHarga(course.price) : '' }) }}
          </p>
          <div class="mt-3">
            <label class="label">{{ t('catalog.detail.pay.refLabel') }}</label>
            <input v-model="referensi" class="input" :placeholder="t('catalog.detail.pay.refPlaceholder')" />
          </div>
          <div v-if="buyError" class="mt-3 alert-error">{{ buyError }}</div>
          <div class="mt-4 flex gap-2">
            <button class="btn-outline w-full rounded-full" :disabled="buying" @click="closeTransferPanel">
              {{ t('common.action.cancel') }}
            </button>
            <button class="btn-primary w-full rounded-full" :disabled="buying" @click="beliTransfer">
              {{ buying ? t('catalog.detail.processing') : t('catalog.detail.pay.createOrder') }}
            </button>
          </div>
        </template>
      </div>
    </div>
  </div>

  <!-- Preview Modal -->
  <div v-if="previewLoading || previewError || previewContents.length > 0" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 p-4 backdrop-blur-sm">
    <div class="relative w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-2xl">
      <button @click="closePreview" class="absolute right-4 top-4 z-20 rounded-full bg-white/80 p-2 text-slate-500 hover:text-slate-800 shadow backdrop-blur-sm transition">
        <Icon name="x" :size="24" />
      </button>

      <!-- Floating countdown timer & language toggle header -->
      <div class="absolute left-4 top-4 z-20 flex flex-wrap items-center gap-2">
        <div
          v-if="!previewLoading && !previewError && previewActiveItem?.type === 'video' && !previewExpired"
          class="flex items-center gap-2 rounded-full bg-slate-900/85 px-3 py-1.5 text-xs font-semibold text-white shadow-lg backdrop-blur-md border border-white/20"
        >
          <span class="inline-block h-2 w-2 rounded-full bg-amber-400 animate-ping"></span>
          <span>
            {{ previewLang === 'hi' ? `मुफ्त प्रीव्यू: ${formatPreviewTime(previewSecondsLeft)} शेष` : `Free Preview: ${formatPreviewTime(previewSecondsLeft)} left` }}
          </span>
        </div>


      </div>

      <div
        class="flex w-full flex-col relative"
        :class="previewActiveItem?.type === 'text'
          ? 'bg-white text-slate-800 items-start justify-start overflow-y-auto max-h-[85vh] min-h-[350px] p-6 pt-16'
          : 'aspect-video bg-slate-900 items-center justify-center p-8 text-slate-400'"
      >
        <div v-if="previewLoading" class="text-white flex flex-col items-center">
           <Icon name="loader" class="animate-spin mb-2" :size="32" />
           {{ t('common.state.loading') }}...
        </div>
        <div v-else-if="previewError" class="text-rose-500">{{ previewError }}</div>

        <!-- ── 1.5 MINUTE PREVIEW EXPIRED OVERLAY ──────────────────────────── -->
        <div
          v-else-if="previewExpired"
          class="relative z-10 flex flex-col items-center justify-center text-center max-w-lg px-6 py-6"
        >
          <div class="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-tr from-amber-500 to-rose-500 text-white shadow-xl shadow-amber-500/30">
            <Icon name="lock" :size="32" />
          </div>

          <h3 class="text-xl md:text-2xl font-black text-white tracking-tight mb-2">
            <template v-if="previewLang === 'hi' || currentLocale() === 'hi'">
              मुफ्त प्रीव्यू समाप्त (1.5 मिनट)
            </template>
            <template v-else>
              Free Preview Ended (1.5 Min)
            </template>
          </h3>

          <p class="text-sm text-slate-300 leading-relaxed mb-6">
            <template v-if="previewLang === 'hi' || currentLocale() === 'hi'">
              आगे का पूरा वीडियो और संपूर्ण कोर्स (सभी 12 मॉड्यूल, 54 पाठ, क्विज़ व मान्यता प्राप्त सर्टिफिकेट) अनलॉक करने के लिए अभी कोर्स खरीदें।
            </template>
            <template v-else>
              To watch the rest of this video and access all 12 modules, 54 lessons, quizzes, and verified certification, please enroll or buy the full course.
            </template>
          </p>

          <div class="flex flex-col sm:flex-row items-center gap-3 w-full justify-center">
            <button
              type="button"
              @click="buyFromPreview"
              class="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 px-7 py-3 text-sm font-bold text-white shadow-lg shadow-emerald-500/30 transition transform hover:scale-[1.02]"
            >
              <Icon name="shopping-cart" :size="18" />
              <template v-if="previewLang === 'hi' || currentLocale() === 'hi'">
                कोर्स अभी खरीदें <span v-if="course">({{ fmtHarga(course.price) }})</span>
              </template>
              <template v-else>
                Buy Full Course <span v-if="course">({{ fmtHarga(course.price) }})</span>
              </template>
            </button>
            <button
              type="button"
              @click="closePreview"
              class="w-full sm:w-auto rounded-full bg-white/10 hover:bg-white/20 px-5 py-3 text-sm font-semibold text-slate-300 hover:text-white transition"
            >
              {{ (previewLang === 'hi' || currentLocale() === 'hi') ? 'बाद में देखें' : 'Close' }}
            </button>
          </div>
        </div>

        <template v-else-if="previewActiveItem">
          <template v-if="previewActiveItem.type === 'video' && previewActiveItem.url">
            <iframe
              v-if="youtubeEmbed(previewActiveItem.url)"
              :key="'yt-' + (previewActiveItem.id || previewActiveItem.url) + '-' + previewLang"
              :src="youtubeEmbed(previewActiveItem.url)!"
              class="h-full w-full object-contain aspect-video"
              frameborder="0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowfullscreen
            ></iframe>
            <video
              v-else
              ref="previewVideoEl"
              :key="'vid-' + (previewActiveItem.id || previewActiveItem.url) + '-' + previewLang"
              :src="assetUrl(previewActiveItem.url)"
              controls
              controlsList="nodownload noplaybackrate"
              disablePictureInPicture
              autoplay
              playsinline
              class="h-full w-full object-contain bg-black select-none"
              @contextmenu.prevent
              @loadedmetadata="onVideoLoadedMetadata"
              @play="onVideoPlay"
              @pause="onVideoPause"
              @timeupdate="onVideoTimeUpdate"
              @ended="onVideoEnded"
            ></video>
          </template>
          <div
            v-else-if="previewActiveItem.type === 'text'"
            class="prose max-w-none text-slate-800 w-full select-none"
            @contextmenu.prevent
            v-html="sanitizeHtml(filterLessonHtml(previewActiveItem.body, previewLang))"
          ></div>
          <iframe
            v-else-if="previewActiveItem.type === 'pdf' && previewActiveItem.url"
            :src="pdfViewerUrl(previewActiveItem.url)"
            class="h-full w-full bg-slate-100"
            @contextmenu.prevent
          ></iframe>
          <div v-else class="text-slate-400">{{ t('catalog.detail.noPreviewContent', 'Content not available for preview') }}</div>
        </template>
      </div>
    </div>
  </div>
</template>
