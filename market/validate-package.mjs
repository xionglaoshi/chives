import {fundPackageSchema,fundPackageDigest} from './package-schema.mjs'
export function validatePackage(pkg){
 const parsed=fundPackageSchema.safeParse(pkg)
 if(!parsed.success||parsed.data.format!==2||fundPackageDigest(parsed.data)!==fundPackageDigest(pkg))
  throw Error('策略包结构、参数或规范化摘要不符')
}
