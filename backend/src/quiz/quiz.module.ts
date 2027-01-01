import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Attempt, AttemptSchema } from '../schemas/attempt.schema';
import { Chunk, ChunkSchema } from '../schemas/chunk.schema';
import { Question, QuestionSchema } from '../schemas/question.schema';
import { QuizSession, QuizSessionSchema } from '../schemas/quiz-session.schema';
import { SourceDocument, SourceDocumentSchema } from '../schemas/source-document.schema';
import { Subject, SubjectSchema } from '../schemas/subject.schema';
import { Topic, TopicSchema } from '../schemas/topic.schema';
import { TopicMastery, TopicMasterySchema } from '../schemas/topic-mastery.schema';
import { QuizController } from './quiz.controller';
import { QUIZ_RANDOM, QuizService } from './quiz.service';

/** Quizzes: pick questions, record attempts, update topic mastery. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Question.name, schema: QuestionSchema },
      { name: Topic.name, schema: TopicSchema },
      { name: Subject.name, schema: SubjectSchema },
      { name: QuizSession.name, schema: QuizSessionSchema },
      { name: Attempt.name, schema: AttemptSchema },
      { name: TopicMastery.name, schema: TopicMasterySchema },
      { name: Chunk.name, schema: ChunkSchema },
      { name: SourceDocument.name, schema: SourceDocumentSchema },
    ]),
  ],
  controllers: [QuizController],
  providers: [QuizService, { provide: QUIZ_RANDOM, useValue: Math.random }],
})
export class QuizModule {}
