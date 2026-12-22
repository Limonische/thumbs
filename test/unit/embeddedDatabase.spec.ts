import { describeDatabase } from '#test/contract/describeDatabase'
import { createTestDatabase } from '#test/helpers/createTestDatabase'

describeDatabase('PGlite', createTestDatabase)
