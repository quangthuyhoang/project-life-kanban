export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  public: {
    Tables: {
      board_columns: {
        Row: {
          category: Database['public']['Enums']['column_category']
          created_at: string
          id: string
          name: string
          position: number
          project_id: string
          slug: string
          updated_at: string
          wip_limit: number | null
        }
        ComputedFields: never
        Insert: {
          category: Database['public']['Enums']['column_category']
          created_at?: string
          id?: string
          name: string
          position: number
          project_id: string
          slug: string
          updated_at?: string
          wip_limit?: number | null
        }
        Update: {
          category?: Database['public']['Enums']['column_category']
          created_at?: string
          id?: string
          name?: string
          position?: number
          project_id?: string
          slug?: string
          updated_at?: string
          wip_limit?: number | null
        }
        Relationships: [
          {
            foreignKeyName: 'board_columns_project_id_fkey'
            columns: ['project_id']
            isOneToOne: false
            referencedRelation: 'projects'
            referencedColumns: ['id']
          },
        ]
      }
      card_events: {
        Row: {
          actor_id: string | null
          attempts: number
          card_id: string | null
          created_at: string
          diff: NonNullable<Json>
          id: number
          kind: string
          last_error: string | null
          origin: Database['public']['Enums']['event_origin']
          project_id: string
          sync_state: Database['public']['Enums']['sync_state']
        }
        ComputedFields: never
        Insert: {
          actor_id?: string | null
          attempts?: number
          card_id?: string | null
          created_at?: string
          diff?: NonNullable<Json>
          id?: never
          kind: string
          last_error?: string | null
          origin: Database['public']['Enums']['event_origin']
          project_id: string
          sync_state?: Database['public']['Enums']['sync_state']
        }
        Update: {
          actor_id?: string | null
          attempts?: number
          card_id?: string | null
          created_at?: string
          diff?: NonNullable<Json>
          id?: never
          kind?: string
          last_error?: string | null
          origin?: Database['public']['Enums']['event_origin']
          project_id?: string
          sync_state?: Database['public']['Enums']['sync_state']
        }
        Relationships: [
          {
            foreignKeyName: 'card_events_actor_id_fkey'
            columns: ['actor_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'card_events_card_id_fkey'
            columns: ['card_id']
            isOneToOne: false
            referencedRelation: 'cards'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'card_events_project_id_fkey'
            columns: ['project_id']
            isOneToOne: false
            referencedRelation: 'projects'
            referencedColumns: ['id']
          },
        ]
      }
      cards: {
        Row: {
          assignee_id: string | null
          body_md: string
          column_id: string
          completed_at: string | null
          created_at: string
          created_by: string | null
          critical: boolean
          critical_reason: string | null
          due_at: string | null
          external_ref: string | null
          external_url: string | null
          id: string
          position: number
          priority: number
          project_id: string
          source: Database['public']['Enums']['card_source']
          start_at: string | null
          title: string
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          assignee_id?: string | null
          body_md?: string
          column_id: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          critical?: boolean
          critical_reason?: string | null
          due_at?: string | null
          external_ref?: string | null
          external_url?: string | null
          id?: string
          position: number
          priority?: number
          project_id: string
          source?: Database['public']['Enums']['card_source']
          start_at?: string | null
          title: string
          updated_at?: string
          version?: number
        }
        Update: {
          assignee_id?: string | null
          body_md?: string
          column_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          critical?: boolean
          critical_reason?: string | null
          due_at?: string | null
          external_ref?: string | null
          external_url?: string | null
          id?: string
          position?: number
          priority?: number
          project_id?: string
          source?: Database['public']['Enums']['card_source']
          start_at?: string | null
          title?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: 'cards_assignee_id_fkey'
            columns: ['assignee_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'cards_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'cards_project_id_column_id_fkey'
            columns: ['project_id', 'column_id']
            isOneToOne: false
            referencedRelation: 'board_columns'
            referencedColumns: ['project_id', 'id']
          },
          {
            foreignKeyName: 'cards_project_id_fkey'
            columns: ['project_id']
            isOneToOne: false
            referencedRelation: 'projects'
            referencedColumns: ['id']
          },
        ]
      }
      comments: {
        Row: {
          answer_to: string | null
          author_id: string | null
          author_type: Database['public']['Enums']['comment_author']
          body: string
          card_id: string
          created_at: string
          id: string
          kind: Database['public']['Enums']['comment_kind']
          options: Json | null
          project_id: string
          resolved_at: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          answer_to?: string | null
          author_id?: string | null
          author_type: Database['public']['Enums']['comment_author']
          body: string
          card_id: string
          created_at?: string
          id?: string
          kind?: Database['public']['Enums']['comment_kind']
          options?: Json | null
          project_id: string
          resolved_at?: string | null
          updated_at?: string
        }
        Update: {
          answer_to?: string | null
          author_id?: string | null
          author_type?: Database['public']['Enums']['comment_author']
          body?: string
          card_id?: string
          created_at?: string
          id?: string
          kind?: Database['public']['Enums']['comment_kind']
          options?: Json | null
          project_id?: string
          resolved_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'comments_answer_to_fkey'
            columns: ['answer_to']
            isOneToOne: false
            referencedRelation: 'comments'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'comments_author_id_fkey'
            columns: ['author_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'comments_project_id_card_id_fkey'
            columns: ['project_id', 'card_id']
            isOneToOne: false
            referencedRelation: 'cards'
            referencedColumns: ['project_id', 'id']
          },
        ]
      }
      integrations: {
        Row: {
          config: NonNullable<Json>
          created_at: string
          cursor: NonNullable<Json>
          id: string
          installation_id: number | null
          last_error: string | null
          project_id: string
          provider: Database['public']['Enums']['integration_provider']
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          config?: NonNullable<Json>
          created_at?: string
          cursor?: NonNullable<Json>
          id?: string
          installation_id?: number | null
          last_error?: string | null
          project_id: string
          provider: Database['public']['Enums']['integration_provider']
          status?: string
          updated_at?: string
        }
        Update: {
          config?: NonNullable<Json>
          created_at?: string
          cursor?: NonNullable<Json>
          id?: string
          installation_id?: number | null
          last_error?: string | null
          project_id?: string
          provider?: Database['public']['Enums']['integration_provider']
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'integrations_project_id_fkey'
            columns: ['project_id']
            isOneToOne: false
            referencedRelation: 'projects'
            referencedColumns: ['id']
          },
        ]
      }
      profiles: {
        Row: {
          avatar_url: string | null
          created_at: string
          display_name: string
          id: string
          timezone: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string
          id: string
          timezone?: string
          updated_at?: string
        }
        Update: {
          avatar_url?: string | null
          created_at?: string
          display_name?: string
          id?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      project_invites: {
        Row: {
          created_at: string
          created_by: string
          expires_at: string
          id: string
          locked_email: string | null
          max_uses: number
          project_id: string
          revoked_at: string | null
          role: Database['public']['Enums']['member_role']
          token_hash: string
          uses: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          expires_at: string
          id?: string
          locked_email?: string | null
          max_uses?: number
          project_id: string
          revoked_at?: string | null
          role: Database['public']['Enums']['member_role']
          token_hash: string
          uses?: number
        }
        Update: {
          created_at?: string
          created_by?: string
          expires_at?: string
          id?: string
          locked_email?: string | null
          max_uses?: number
          project_id?: string
          revoked_at?: string | null
          role?: Database['public']['Enums']['member_role']
          token_hash?: string
          uses?: number
        }
        Relationships: [
          {
            foreignKeyName: 'project_invites_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'project_invites_project_id_fkey'
            columns: ['project_id']
            isOneToOne: false
            referencedRelation: 'projects'
            referencedColumns: ['id']
          },
        ]
      }
      project_members: {
        Row: {
          added_at: string
          added_by: string | null
          project_id: string
          replica_id: string
          role: Database['public']['Enums']['member_role']
          user_id: string
        }
        ComputedFields: never
        Insert: {
          added_at?: string
          added_by?: string | null
          project_id: string
          replica_id?: string
          role: Database['public']['Enums']['member_role']
          user_id: string
        }
        Update: {
          added_at?: string
          added_by?: string | null
          project_id?: string
          replica_id?: string
          role?: Database['public']['Enums']['member_role']
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'project_members_added_by_fkey'
            columns: ['added_by']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'project_members_project_id_fkey'
            columns: ['project_id']
            isOneToOne: false
            referencedRelation: 'projects'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'project_members_user_id_fkey'
            columns: ['user_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
        ]
      }
      projects: {
        Row: {
          archived_at: string | null
          color: string
          created_at: string
          created_by: string | null
          icon: string | null
          id: string
          is_private_inbox: boolean
          kind: Database['public']['Enums']['project_kind']
          name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          archived_at?: string | null
          color?: string
          created_at?: string
          created_by?: string | null
          icon?: string | null
          id?: string
          is_private_inbox?: boolean
          kind?: Database['public']['Enums']['project_kind']
          name: string
          updated_at?: string
        }
        Update: {
          archived_at?: string | null
          color?: string
          created_at?: string
          created_by?: string | null
          icon?: string | null
          id?: string
          is_private_inbox?: boolean
          kind?: Database['public']['Enums']['project_kind']
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: 'projects_created_by_fkey'
            columns: ['created_by']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
        ]
      }
      today_items: {
        Row: {
          card_id: string
          created_at: string
          day: string
          done_at: string | null
          rank: number
          replica_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          card_id: string
          created_at?: string
          day: string
          done_at?: string | null
          rank: number
          replica_id?: string
          user_id: string
        }
        Update: {
          card_id?: string
          created_at?: string
          day?: string
          done_at?: string | null
          rank?: number
          replica_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: 'today_items_card_id_fkey'
            columns: ['card_id']
            isOneToOne: false
            referencedRelation: 'cards'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'today_items_user_id_fkey'
            columns: ['user_id']
            isOneToOne: false
            referencedRelation: 'profiles'
            referencedColumns: ['id']
          },
        ]
      }
      webhook_deliveries: {
        Row: {
          delivery_id: string
          event: string
          processed_at: string | null
          received_at: string
          status: string
        }
        ComputedFields: never
        Insert: {
          delivery_id: string
          event: string
          processed_at?: string | null
          received_at?: string
          status?: string
        }
        Update: {
          delivery_id?: string
          event?: string
          processed_at?: string | null
          received_at?: string
          status?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      backfill_user_defaults: { Args: Record<PropertyKey, never>; Returns: number }
      create_default_columns: {
        Args: { p_project_id: string; p_template: string }
        Returns: undefined
      }
      is_member: {
        Args: { p_min_role?: Database['public']['Enums']['member_role']; p_project_id: string }
        Returns: boolean
      }
      provision_user: {
        Args: { p_email: string; p_meta: Json; p_user_id: string }
        Returns: undefined
      }
      role_rank: { Args: { r: Database['public']['Enums']['member_role'] }; Returns: number }
      shares_project_with: { Args: { p_user_id: string }; Returns: boolean }
      today_candidates: {
        Args: { p_day?: string }
        Returns: {
          card_id: string
          column_category: Database['public']['Enums']['column_category']
          column_id: string
          critical: boolean
          done_at: string
          due_at: string
          priority: number
          project_id: string
          project_name: string
          rank: number
          reasons: string[]
          source: Database['public']['Enums']['card_source']
          start_at: string
          title: string
          version: number
        }[]
      }
      week_progress: {
        Args: { p_day?: string }
        Returns: {
          color: string
          done: number
          name: string
          open: number
          project_id: string
        }[]
      }
    }
    Enums: {
      card_source: 'manual' | 'github_issue' | 'gmail' | 'gcal' | 'claude'
      column_category:
        'inbox' | 'backlog' | 'todo' | 'in_progress' | 'blocked' | 'pending_approval' | 'done'
      comment_author: 'user' | 'claude'
      comment_kind: 'note' | 'question' | 'answer'
      event_origin: 'user' | 'claude' | 'github' | 'system'
      integration_provider: 'github'
      member_role: 'owner' | 'editor' | 'approver' | 'viewer'
      project_kind: 'business' | 'personal'
      sync_state: 'none' | 'pending' | 'done' | 'failed'
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      card_source: ['manual', 'github_issue', 'gmail', 'gcal', 'claude'],
      column_category: [
        'inbox',
        'backlog',
        'todo',
        'in_progress',
        'blocked',
        'pending_approval',
        'done',
      ],
      comment_author: ['user', 'claude'],
      comment_kind: ['note', 'question', 'answer'],
      event_origin: ['user', 'claude', 'github', 'system'],
      integration_provider: ['github'],
      member_role: ['owner', 'editor', 'approver', 'viewer'],
      project_kind: ['business', 'personal'],
      sync_state: ['none', 'pending', 'done', 'failed'],
    },
  },
} as const
