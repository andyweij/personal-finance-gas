import { parseHealthReport, type HealthStats } from '../../../shared/aiHealthCheck';
import { requestHealthCheck } from './aiClient';
import { noteAiUsage } from './aiUi';

export async function generateHealthReport(stats: HealthStats) {
  const result = await requestHealthCheck(stats);
  noteAiUsage(result.usedToday, result.dailyLimit);
  return parseHealthReport(result.report);
}
