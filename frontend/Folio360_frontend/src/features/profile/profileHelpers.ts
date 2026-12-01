import { API_CONFIG } from '@/services/config';
import type { ActivityCategory } from '@/types/api';
import { toSafeMediaUrl } from '@/utils/urlSecurity';
import { ALL_CATALOG_INTERESTS } from './interestsCatalog';

export interface ActivityOption {
  key: ActivityCategory;
  label: string;
  placeholder: string;
}

export const ACTIVITY_OPTIONS: ActivityOption[] = [
  {
    key: 'studying',
    label: 'Studying',
    placeholder: 'e.g., Pursuing B.Tech in Computer Science',
  },
  {
    key: 'working',
    label: 'Working',
    placeholder: 'e.g., Software Engineer at Acme Corp',
  },
  {
    key: 'interning',
    label: 'Interning',
    placeholder: 'e.g., Backend Engineering Intern',
  },
  {
    key: 'freelancing',
    label: 'Freelancing',
    placeholder: 'e.g., Working as a web developer',
  },
  {
    key: 'job_seeking',
    label: 'Job Seeking',
    placeholder: 'e.g., Looking for full-stack roles',
  },
  {
    key: 'researching',
    label: 'Researching',
    placeholder: 'e.g., Exploring distributed consensus systems',
  },
  {
    key: 'building_project',
    label: 'Building a Project / Startup',
    placeholder: 'e.g., Developing a personal portfolio platform',
  },
  {
    key: 'learning_skills',
    label: 'Learning New Skills',
    placeholder: 'e.g., Learning Rust and cloud architecture',
  },
  {
    key: 'other',
    label: 'Other',
    placeholder: 'Optional short description',
  },
];

export const SUGGESTED_INTERESTS: string[] = ALL_CATALOG_INTERESTS;

export function resolveAvatarUrl(url: string | null | undefined): string | null {
  const safeUrl = toSafeMediaUrl(url);
  if (!safeUrl) return null;
  if (
    safeUrl.startsWith('http://') ||
    safeUrl.startsWith('https://') ||
    safeUrl.startsWith('blob:') ||
    safeUrl.startsWith('data:')
  ) {
    return safeUrl;
  }
  if (API_CONFIG.apiBaseUrl.startsWith('http://') || API_CONFIG.apiBaseUrl.startsWith('https://')) {
    try {
      const origin = new URL(API_CONFIG.apiBaseUrl).origin;
      return `${origin}${safeUrl.startsWith('/') ? safeUrl : `/${safeUrl}`}`;
    } catch {
      return safeUrl;
    }
  }
  return safeUrl;
}
