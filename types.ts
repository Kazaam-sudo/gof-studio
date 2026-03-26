export type Category = 'pose' | 'outfit' | 'cam' | 'light' | 'skin' | 'vid'
export type Style = 'realism' | 'anime'

export interface PromptItem {
  id: string        // slugified english name
  category: Category
  name: string      // English name
  nameRu: string    // Russian name
  prompt: string    // the "ch" field content
  tags?: string[]   // subcategory tags like "standing", "sitting", "lying", "kneeling", "active"
}
