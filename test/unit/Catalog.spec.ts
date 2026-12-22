import { describeCatalog } from '#test/contract/describeCatalog'
import { createTestDatabase } from '#test/fakes/createTestDatabase'

describeCatalog('PGlite', createTestDatabase)
