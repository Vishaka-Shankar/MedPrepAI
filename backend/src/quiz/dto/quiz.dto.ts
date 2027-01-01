import { Type } from 'class-transformer';
import { IsIn, IsInt, IsMongoId, IsOptional, Max, Min, ValidateIf } from 'class-validator';
import { SUBJECT_KEYS, SubjectKey } from '../../chat/subjects';
import { QUIZ_MODES, QuizMode } from '../../schemas/quiz-session.schema';

export const MIN_QUESTIONS = 5;
export const MAX_QUESTIONS = 30;
export const DEFAULT_QUESTIONS = 10;

/**
 * POST /quiz/sessions (SRS REQ-PRQ-2: by subject, topic and number of questions).
 * - mode "topic": questions from one topic (topicId required)
 * - mode "adaptive": topics chosen by study priority P_t (REQ-PRQ-7), from one subject or all
 */
export class StartQuizDto {
  @IsIn(QUIZ_MODES, { message: `mode must be one of: ${QUIZ_MODES.join(', ')}` })
  mode!: QuizMode;

  @ValidateIf((dto: StartQuizDto) => dto.mode === 'topic')
  @IsMongoId({ message: 'topicId must be a topic id' })
  topicId?: string;

  @IsOptional()
  @IsIn(SUBJECT_KEYS, { message: `subject must be one of: ${SUBJECT_KEYS.join(', ')}` })
  subject?: SubjectKey | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'count must be a whole number' })
  @Min(MIN_QUESTIONS, { message: `count must be at least ${MIN_QUESTIONS}` })
  @Max(MAX_QUESTIONS, { message: `count must be at most ${MAX_QUESTIONS}` })
  count?: number;
}

/** POST /quiz/sessions/:id/answers */
export class AnswerDto {
  @IsMongoId({ message: 'questionId must be a question id' })
  questionId!: string;

  @Type(() => Number)
  @IsInt({ message: 'selectedOption must be a whole number' })
  @Min(0, { message: 'selectedOption must be 0 or more' })
  @Max(9, { message: 'selectedOption must be at most 9' })
  selectedOption!: number;
}
