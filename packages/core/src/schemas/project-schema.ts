import { z } from 'zod';

export const projectSchema = z.object({
  name: z.string().min(3, "项目名称至少 3 个字符").max(50, "项目名称最多 50 个字符"),
  template: z.union([
    z.enum([
      'app',
      'lib',
      'common',
      'ko',
      'bsp',
      'python_native_lib',
      'uorb_pubsub',
      'vsoa_pubsub',
      'fast_dds_pubsub'
    ]),
    // RealEvo 4.x 完整模板名，如 cmake_app、realevo_ko
    z.custom<`cmake_${string}` | `realevo_${string}`>(
      (value) => typeof value === 'string' && /^(cmake|realevo)_[a-z0-9_]+$/.test(value),
      { message: '模板名需为内置模板或 cmake_xxx / realevo_xxx' },
    ),
  ]).optional(),
  type: z.enum([
    'cmake',
    'automake',
    'realevo',
    'ros2',
    'python',
    'cython',
    'go',
    'javascript'
  ]).optional(),
  source: z.string().optional(),
  branch: z.string().optional(),
  debugLevel: z.enum(['debug', 'release']).optional(),
  makeTool: z.enum(['make', 'ninja']).default('make')
});

export type ProjectConfig = z.infer<typeof projectSchema>;
