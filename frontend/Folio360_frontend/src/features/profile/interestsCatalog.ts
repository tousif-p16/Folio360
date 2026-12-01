export interface InterestCategory {
  id: string;
  label: string;
  shortLabel: string;
  interests: string[];
}

export const INTEREST_CATEGORIES: InterestCategory[] = [
  {
    id: 'technology',
    label: 'Technology & Computing',
    shortLabel: 'Technology',
    interests: [
      'Software Engineering',
      'Artificial Intelligence',
      'Machine Learning',
      'Data Science',
      'Web Development',
      'Mobile Development',
      'Cloud Computing',
      'Cybersecurity',
      'DevOps',
      'Blockchain',
      'Robotics',
      'Internet of Things',
      'Computer Vision',
      'Natural Language Processing',
      'Open Source',
      'Game Development',
      'Database Systems',
      'Networking',
    ],
  },
  {
    id: 'engineering',
    label: 'Engineering',
    shortLabel: 'Engineering',
    interests: [
      'Mechanical Engineering',
      'Civil Engineering',
      'Electrical Engineering',
      'Electronics Engineering',
      'Aerospace Engineering',
      'Automotive Engineering',
      'Renewable Energy',
      'Embedded Systems',
      'Industrial Engineering',
      'Manufacturing',
      'Structural Engineering',
      'Biotechnology',
      'Chemical Engineering',
    ],
  },
  {
    id: 'business',
    label: 'Business & Entrepreneurship',
    shortLabel: 'Business',
    interests: [
      'Entrepreneurship',
      'Startups',
      'Business Management',
      'Marketing',
      'Digital Marketing',
      'Finance',
      'Investment',
      'Accounting',
      'Consulting',
      'Product Management',
      'Human Resources',
      'Business Analytics',
      'E-Commerce',
      'Sales',
      'Economics',
    ],
  },
  {
    id: 'design',
    label: 'Design & Creativity',
    shortLabel: 'Design',
    interests: [
      'UI/UX Design',
      'Graphic Design',
      'Product Design',
      'Interior Design',
      'Architecture',
      'Photography',
      'Videography',
      'Animation',
      'Illustration',
      'Fashion Design',
      'Creative Writing',
      'Filmmaking',
      'Content Creation',
      'Music Production',
    ],
  },
  {
    id: 'science',
    label: 'Science & Research',
    shortLabel: 'Science',
    interests: [
      'Physics',
      'Chemistry',
      'Biology',
      'Mathematics',
      'Astronomy',
      'Environmental Science',
      'Neuroscience',
      'Scientific Research',
      'Biotechnology',
      'Psychology',
      'Statistics',
    ],
  },
  {
    id: 'healthcare',
    label: 'Healthcare & Medicine',
    shortLabel: 'Healthcare',
    interests: [
      'Medicine',
      'Nursing',
      'Pharmacy',
      'Public Health',
      'Healthcare Technology',
      'Medical Research',
      'Physiotherapy',
      'Nutrition',
      'Healthcare Management',
    ],
  },
  {
    id: 'law',
    label: 'Law & Governance',
    shortLabel: 'Law',
    interests: [
      'Law',
      'Legal Research',
      'Public Policy',
      'Political Science',
      'Governance',
      'International Relations',
      'Diplomacy',
      'Civil Services',
      'Public Administration',
    ],
  },
  {
    id: 'humanities',
    label: 'Social Sciences & Humanities',
    shortLabel: 'Humanities',
    interests: [
      'Sociology',
      'History',
      'Philosophy',
      'Psychology',
      'Anthropology',
      'Linguistics',
      'Literature',
      'Cultural Studies',
      'Journalism',
      'Social Work',
    ],
  },
  {
    id: 'education',
    label: 'Education',
    shortLabel: 'Education',
    interests: [
      'Teaching',
      'Educational Technology',
      'Academic Research',
      'Mentoring',
      'Curriculum Development',
      'Learning Sciences',
    ],
  },
  {
    id: 'sports',
    label: 'Sports & Fitness',
    shortLabel: 'Sports',
    interests: [
      'Football',
      'Cricket',
      'Basketball',
      'Badminton',
      'Tennis',
      'Athletics',
      'Swimming',
      'Fitness',
      'Gym',
      'Yoga',
      'Martial Arts',
      'Cycling',
      'Adventure Sports',
    ],
  },
  {
    id: 'leadership',
    label: 'Leadership & Community',
    shortLabel: 'Leadership',
    interests: [
      'Student Leadership',
      'Volunteering',
      'Community Service',
      'Event Management',
      'Social Impact',
      'NGO Activities',
      'Public Speaking',
      'Debate',
      'Leadership',
      'Team Building',
    ],
  },
  {
    id: 'other',
    label: 'Personal & Other Interests',
    shortLabel: 'Other',
    interests: [
      'Reading',
      'Travelling',
      'Gaming',
      'Cooking',
      'Music',
      'Dance',
      'Gardening',
      'Pets',
      'Personal Finance',
      'Lifestyle',
      'Sustainability',
      'Meditation',
    ],
  },
];

export const ALL_CATALOG_INTERESTS: string[] = Array.from(
  new Set(INTEREST_CATEGORIES.flatMap((cat) => cat.interests)),
);

export function filterInterestsByCategoryAndQuery(
  query: string,
  categoryId: string,
): { category: InterestCategory; items: string[] }[] {
  const q = query.trim().toLowerCase();
  const cats =
    categoryId === 'all'
      ? INTEREST_CATEGORIES
      : INTEREST_CATEGORIES.filter((c) => c.id === categoryId);

  return cats
    .map((category) => {
      const items = q
        ? category.interests.filter((item) => item.toLowerCase().includes(q))
        : category.interests;
      return { category, items };
    })
    .filter((group) => group.items.length > 0);
}

export function isInterestSelected(selected: string[], candidate: string): boolean {
  const target = candidate.trim().toLowerCase();
  return selected.some((item) => item.trim().toLowerCase() === target);
}

export function toggleInterestItem(selected: string[], candidate: string): string[] {
  const cleaned = candidate.trim();
  if (!cleaned) return selected;
  const target = cleaned.toLowerCase();
  if (selected.some((item) => item.trim().toLowerCase() === target)) {
    return selected.filter((item) => item.trim().toLowerCase() !== target);
  }
  return [...selected, cleaned];
}

export function addCustomInterestItem(selected: string[], raw: string): string[] {
  const cleaned = raw.trim();
  if (!cleaned) return selected;
  if (isInterestSelected(selected, cleaned)) return selected;
  return [...selected, cleaned];
}
