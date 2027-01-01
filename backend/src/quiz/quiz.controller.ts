import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { PublicUser } from '../users/users.service';
import { AnswerDto, StartQuizDto } from './dto/quiz.dto';
import { AnswerResult, CatalogSubject, QuizResult, QuizService, QuizView } from './quiz.service';

/** Practice quizzes (SRS 4.4). Every route needs a JWT (global guard); a student only sees their own quizzes. */
@Controller('quiz')
export class QuizController {
  constructor(private readonly quiz: QuizService) {}

  @Get('catalog')
  catalog(): Promise<CatalogSubject[]> {
    return this.quiz.catalog();
  }

  @Post('sessions')
  start(@CurrentUser() user: PublicUser, @Body() dto: StartQuizDto): Promise<QuizView> {
    return this.quiz.start(user.id, dto);
  }

  @Post('sessions/:id/answers')
  @HttpCode(200)
  answer(@CurrentUser() user: PublicUser, @Param('id') id: string, @Body() dto: AnswerDto): Promise<AnswerResult> {
    return this.quiz.answer(user.id, id, dto);
  }

  @Post('sessions/:id/finish')
  @HttpCode(200)
  finish(@CurrentUser() user: PublicUser, @Param('id') id: string): Promise<QuizResult> {
    return this.quiz.finish(user.id, id);
  }
}
