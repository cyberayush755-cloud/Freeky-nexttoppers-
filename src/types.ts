export interface Category {
  id: string;
  label: string;
  icon: string;
  sortOrder?: number;
}

export interface Batch {
  id: string;
  batchId?: string;
  title: string;
  name?: string;
  description?: string;
  category: string;
  exam: string[];
  image: string;
  startDate: string;
  endDate: string;
  price: string;
  discountPrice: string;
  action: string;
  timetableImages?: string[];
  sortOrder?: number;
}

export interface Subject {
  id: string;
  batchId: string;
  name: string;
  subject?: string;
  description?: string;
  image?: string;
  lectureCount: number;
  tagCount?: number;
  icon: string;
  sourceUrl?: string;
  sortOrder?: number;
}

export interface Chapter {
  id: string;
  batchId: string;
  subjectId: string;
  name: string;
  chapter?: string;
  description?: string;
  videoCount: number;
  notescount: number;
  dppcount: number;
  sourceUrl?: string;
  sortOrder?: number;
}

export interface ContentItem {
  id: string;
  batchId: string;
  subjectId: string;
  chapterId: string;
  contentType: 'Lectures' | 'Notes' | 'Dpps';
  teacherName?: string;
  name: string;
  title?: string;
  description?: string;
  image: string;
  duration?: string;
  date?: string;
  destinationUrl: string;
  notes_url?: string;
  notesUrl?: string;
  programId?: string;
  videoId?: string;
  typeId?: string;
  sortOrder?: number;
}

export interface LiveScheduleItem {
  id: string;
  batchId: string;
  batchName?: string;
  name: string;
  subjectName?: string;
  teacherName?: string;
  image: string;
  duration?: string;
  date: string;
  status: string;
  destinationUrl: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  message: string;
  platform: string;
  image?: string;
  action_button_name?: string;
  action_button_link?: string;
  popup?: boolean;
  createdAt: string;
  read?: boolean;
}

export interface CatalogStats {
  totalBatches: number;
  totalSubjects: number;
  totalChapters: number;
  totalVideos: number;
  totalNotes: number;
  totalDpps: number;
  totalCategories: number;
}
