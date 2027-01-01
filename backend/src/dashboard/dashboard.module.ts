import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Attempt, AttemptSchema } from '../schemas/attempt.schema';
import { Subject, SubjectSchema } from '../schemas/subject.schema';
import { Topic, TopicSchema } from '../schemas/topic.schema';
import { TopicMastery, TopicMasterySchema } from '../schemas/topic-mastery.schema';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Subject.name, schema: SubjectSchema },
      { name: Topic.name, schema: TopicSchema },
      { name: TopicMastery.name, schema: TopicMasterySchema },
      { name: Attempt.name, schema: AttemptSchema },
    ]),
  ],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
