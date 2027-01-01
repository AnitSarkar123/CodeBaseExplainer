// Mirrors the live schema. The Supabase type generator could not be run in this
// environment (`pnpm dlx supabase gen types` fails before it starts), so the
// queue and storage tables and RPCs are hand-written to match the migrations in
// supabase/migrations/. Regenerate once the generator works again and diff the
// result against this file; anything the generator drops was invented.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      ai_token_usage: {
        Row: {
          day: string
          provider: string
          tokens: number
          updated_at: string
        }
        Insert: {
          day?: string
          provider: string
          tokens?: number
          updated_at?: string
        }
        Update: {
          day?: string
          provider?: string
          tokens?: number
          updated_at?: string
        }
        Relationships: []
      }
      ai_cache: {
        Row: {
          body: string
          created_at: string
          id: string
          key: string
          model: string
          organization_id: string
          task: string
        }
        Insert: {
          body: string
          created_at?: string
          id?: string
          key: string
          model: string
          organization_id: string
          task: string
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          key?: string
          model?: string
          organization_id?: string
          task?: string
        }
        Relationships: [
          {
            foreignKeyName: "ai_cache_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      analyses: {
        Row: {
          analysis_detail: Json | null
          commit_sha: string | null
          coverage: Json | null
          estimated_repo_bytes: number | null
          ingestion_state: Json | null
          created_at: string
          detected_projects: Json | null
          error: string | null
          finished_at: string | null
          id: string
          organization_id: string
          project_id: string
          python_projects: Json | null
          python_symbols: Json | null
          ref_name: string
          ref_type: string
          schema_version: number | null
          stage: Database["public"]["Enums"]["analysis_stage"] | null
          stage_message: string | null
          started_at: string | null
          status: Database["public"]["Enums"]["analysis_status"]
        }
        Insert: {
          analysis_detail?: Json | null
          commit_sha?: string | null
          coverage?: Json | null
          estimated_repo_bytes?: number | null
          ingestion_state?: Json | null
          created_at?: string
          detected_projects?: Json | null
          error?: string | null
          finished_at?: string | null
          id?: string
          organization_id: string
          project_id: string
          python_projects?: Json | null
          python_symbols?: Json | null
          ref_name?: string
          ref_type?: string
          schema_version?: number | null
          stage?: Database["public"]["Enums"]["analysis_stage"] | null
          stage_message?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["analysis_status"]
        }
        Update: {
          analysis_detail?: Json | null
          commit_sha?: string | null
          coverage?: Json | null
          estimated_repo_bytes?: number | null
          ingestion_state?: Json | null
          created_at?: string
          detected_projects?: Json | null
          error?: string | null
          finished_at?: string | null
          id?: string
          organization_id?: string
          project_id?: string
          python_projects?: Json | null
          python_symbols?: Json | null
          ref_name?: string
          ref_type?: string
          schema_version?: number | null
          stage?: Database["public"]["Enums"]["analysis_stage"] | null
          stage_message?: string | null
          started_at?: string | null
          status?: Database["public"]["Enums"]["analysis_status"]
        }
        Relationships: [
          {
            foreignKeyName: "analyses_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "analyses_project_id_organization_id_fkey"
            columns: ["project_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      artifacts: {
        Row: {
          analysis_id: string
          bucket: string
          created_at: string
          id: string
          metadata: Json | null
          mime_type: string
          organization_id: string
          path: string
          size_bytes: number
        }
        Insert: {
          analysis_id: string
          bucket: string
          created_at?: string
          id?: string
          metadata?: Json | null
          mime_type: string
          organization_id: string
          path: string
          size_bytes: number
        }
        Update: {
          analysis_id?: string
          bucket?: string
          created_at?: string
          id?: string
          metadata?: Json | null
          mime_type?: string
          organization_id?: string
          path?: string
          size_bytes?: number
        }
        Relationships: [
          {
            foreignKeyName: "artifacts_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "artifacts_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      queue_job_dependencies: {
        Row: {
          created_at: string
          depends_on_job_id: number
          job_id: number
        }
        Insert: {
          created_at?: string
          depends_on_job_id: number
          job_id: number
        }
        Update: {
          created_at?: string
          depends_on_job_id?: number
          job_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "queue_job_dependencies_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "queue_jobs_meta"
            referencedColumns: ["msg_id"]
          },
          {
            foreignKeyName: "queue_job_dependencies_depends_on_job_id_fkey"
            columns: ["depends_on_job_id"]
            isOneToOne: false
            referencedRelation: "queue_jobs_meta"
            referencedColumns: ["msg_id"]
          },
        ]
      }
      edges: {
        Row: {
          analysis_id: string
          id: string
          kind: string
          line: number
          organization_id: string
          source_file_id: string
          specifier: string
          target_file_id: string
          type_only: boolean
        }
        Insert: {
          analysis_id: string
          id?: string
          kind: string
          line: number
          organization_id: string
          source_file_id: string
          specifier: string
          target_file_id: string
          type_only: boolean
        }
        Update: {
          analysis_id?: string
          id?: string
          kind?: string
          line?: number
          organization_id?: string
          source_file_id?: string
          specifier?: string
          target_file_id?: string
          type_only?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "edges_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "edges_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "edges_source_file_id_organization_id_fkey"
            columns: ["source_file_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "edges_target_file_id_organization_id_fkey"
            columns: ["target_file_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["id", "organization_id"]
          },
        ]
      }
      file_roles: {
        Row: {
          file_id: string
          id: string
          organization_id: string
          role: string
          source: string
        }
        Insert: {
          file_id: string
          id?: string
          organization_id: string
          role: string
          source: string
        }
        Update: {
          file_id?: string
          id?: string
          organization_id?: string
          role?: string
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "file_roles_file_id_organization_id_fkey"
            columns: ["file_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "file_roles_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      files: {
        Row: {
          analysis_id: string
          bytes: number | null
          exports: string[] | null
          fan_in: number | null
          fan_out: number | null
          hash: string | null
          id: string
          lines: number | null
          module: string | null
          organization_id: string
          path: string
          reached_by: string | null
          skip_detail: string | null
          skip_reason: string | null
        }
        Insert: {
          analysis_id: string
          bytes?: number | null
          exports?: string[] | null
          fan_in?: number | null
          fan_out?: number | null
          hash?: string | null
          id?: string
          lines?: number | null
          module?: string | null
          organization_id: string
          path: string
          reached_by?: string | null
          skip_detail?: string | null
          skip_reason?: string | null
        }
        Update: {
          analysis_id?: string
          bytes?: number | null
          exports?: string[] | null
          fan_in?: number | null
          fan_out?: number | null
          hash?: string | null
          id?: string
          lines?: number | null
          module?: string | null
          organization_id?: string
          path?: string
          reached_by?: string | null
          skip_detail?: string | null
          skip_reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "files_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "files_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      insights: {
        Row: {
          analysis_id: string
          body: string
          created_at: string
          id: string
          organization_id: string
        }
        Insert: {
          analysis_id: string
          body: string
          created_at?: string
          id?: string
          organization_id: string
        }
        Update: {
          analysis_id?: string
          body?: string
          created_at?: string
          id?: string
          organization_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "insights_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "insights_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      organizations: {
        Row: {
          created_at: string
          id: string
        }
        Insert: {
          created_at?: string
          id: string
        }
        Update: {
          created_at?: string
          id?: string
        }
        Relationships: []
      }
      projects: {
        Row: {
          created_at: string
          id: string
          organization_id: string
          repo_name: string
          repo_owner: string
        }
        Insert: {
          created_at?: string
          id?: string
          organization_id: string
          repo_name: string
          repo_owner: string
        }
        Update: {
          created_at?: string
          id?: string
          organization_id?: string
          repo_name?: string
          repo_owner?: string
        }
        Relationships: [
          {
            foreignKeyName: "projects_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      queue_jobs_dlq_meta: {
        Row: {
          attempts: number
          failed_at: string
          failure_reason: string
          idempotency_key: string
          job_type: string
          msg_id: number
          organization_id: string
          original_msg_id: number
          payload: Json
        }
        Insert: {
          attempts: number
          failed_at?: string
          failure_reason: string
          idempotency_key: string
          job_type: string
          msg_id: number
          organization_id: string
          original_msg_id: number
          payload: Json
        }
        Update: {
          attempts?: number
          failed_at?: string
          failure_reason?: string
          idempotency_key?: string
          job_type?: string
          msg_id?: number
          organization_id?: string
          original_msg_id?: number
          payload?: Json
        }
        Relationships: [
          {
            foreignKeyName: "queue_jobs_dlq_meta_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      queue_jobs_meta: {
        Row: {
          analysis_id: string | null
          attempts: number
          checkpoint: Json | null
          completed_at: string | null
          created_at: string
          heartbeat_at: string | null
          idempotency_key: string
          job_type: string
          last_error: string | null
          lease_expires_at: string | null
          max_attempts: number
          msg_id: number
          organization_id: string
          payload: Json
          priority: number
          result: Json | null
          started_at: string | null
          status: string
        }
        Insert: {
          analysis_id?: string | null
          attempts?: number
          checkpoint?: Json | null
          completed_at?: string | null
          created_at?: string
          heartbeat_at?: string | null
          idempotency_key: string
          job_type: string
          last_error?: string | null
          lease_expires_at?: string | null
          max_attempts?: number
          msg_id: number
          organization_id: string
          payload: Json
          priority?: number
          result?: Json | null
          started_at?: string | null
          status?: string
        }
        Update: {
          analysis_id?: string | null
          attempts?: number
          checkpoint?: Json | null
          completed_at?: string | null
          created_at?: string
          heartbeat_at?: string | null
          idempotency_key?: string
          job_type?: string
          last_error?: string | null
          lease_expires_at?: string | null
          max_attempts?: number
          msg_id?: number
          organization_id?: string
          payload?: Json
          priority?: number
          result?: Json | null
          started_at?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "queue_jobs_meta_analysis_id_fkey"
            columns: ["analysis_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "queue_jobs_meta_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      routes: {
        Row: {
          analysis_id: string
          file_id: string
          id: string
          line: number
          method: string
          organization_id: string
          path: string
        }
        Insert: {
          analysis_id: string
          file_id: string
          id?: string
          line: number
          method: string
          organization_id: string
          path: string
        }
        Update: {
          analysis_id?: string
          file_id?: string
          id?: string
          line?: number
          method?: string
          organization_id?: string
          path?: string
        }
        Relationships: [
          {
            foreignKeyName: "routes_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "routes_file_id_organization_id_fkey"
            columns: ["file_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "routes_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      symbols: {
        Row: {
          analysis_id: string
          doc_comment: string | null
          evidence: Json
          exported: boolean
          file_id: string
          id: string
          kind: string
          language: string
          metadata: Json
          name: string
          organization_id: string
          qualified_name: string
          signature: string | null
          source_range: Json
        }
        Insert: {
          analysis_id: string
          doc_comment?: string | null
          evidence?: Json
          exported: boolean
          file_id: string
          id?: string
          kind: string
          language: string
          metadata?: Json
          name: string
          organization_id: string
          qualified_name: string
          signature?: string | null
          source_range: Json
        }
        Update: {
          analysis_id?: string
          doc_comment?: string | null
          evidence?: Json
          exported?: boolean
          file_id?: string
          id?: string
          kind?: string
          language?: string
          metadata?: Json
          name?: string
          organization_id?: string
          qualified_name?: string
          signature?: string | null
          source_range?: Json
        }
        Relationships: [
          {
            foreignKeyName: "symbols_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "symbols_file_id_organization_id_fkey"
            columns: ["file_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "symbols_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      relationships: {
        Row: {
          analysis_id: string
          evidence: string
          file_id: string
          from_kind: string
          from_qualified_name: string
          id: string
          kind: string
          language: string
          metadata: Json
          organization_id: string
          resolution_status: Database["public"]["Enums"]["relationship_resolution"]
          source_range: Json
          to_kind: string
          to_qualified_name: string | null
        }
        Insert: {
          analysis_id: string
          evidence: string
          file_id: string
          from_kind: string
          from_qualified_name: string
          id?: string
          kind: string
          language: string
          metadata?: Json
          organization_id: string
          resolution_status: Database["public"]["Enums"]["relationship_resolution"]
          source_range: Json
          to_kind: string
          to_qualified_name?: string | null
        }
        Update: {
          analysis_id?: string
          evidence?: string
          file_id?: string
          from_kind?: string
          from_qualified_name?: string
          id?: string
          kind?: string
          language?: string
          metadata?: Json
          organization_id?: string
          resolution_status?: Database["public"]["Enums"]["relationship_resolution"]
          source_range?: Json
          to_kind?: string
          to_qualified_name?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "relationships_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "relationships_file_id_organization_id_fkey"
            columns: ["file_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "files"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "relationships_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      wiki_documents: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          body: string
          model: string
          citations: Json
          dropped_citations: number
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          body: string
          model: string
          citations?: Json
          dropped_citations?: number
          created_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          body?: string
          model?: string
          citations?: Json
          dropped_citations?: number
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "wiki_documents_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          }
        ]
      },
      chat_sessions: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          title: string
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          title?: string
          created_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          title?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_sessions_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "chat_sessions_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          }
        ]
      }
      chat_messages: {
        Row: {
          id: string
          organization_id: string
          session_id: string
          role: string
          content: string
          tool_name: string | null
          tool_result: Json | null
          citations: Json | null
          summary: boolean
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          session_id: string
          role: string
          content: string
          tool_name?: string | null
          tool_result?: Json | null
          citations?: Json | null
          summary?: boolean
          created_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          session_id?: string
          role?: string
          content?: string
          tool_name?: string | null
          tool_result?: Json | null
          citations?: Json | null
          summary?: boolean
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_messages_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chat_messages_session_id_organization_id_fkey"
            columns: ["session_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "chat_sessions"
            referencedColumns: ["id", "organization_id"]
          }
        ]
      },
      retrieval_chunks: {
        Row: {
          analysis_id: string
          chunk_kind: string
          content_hash: string
          created_at: string
          end_line: number
          id: string
          language: string
          organization_id: string
          path: string
          search: unknown
          start_line: number
          symbol_kind: string | null
          symbol_name: string | null
          token_estimate: number
        }
        Insert: {
          analysis_id: string
          chunk_kind: string
          content_hash: string
          created_at?: string
          end_line: number
          id?: string
          language: string
          organization_id: string
          path: string
          search?: unknown
          start_line: number
          symbol_kind?: string | null
          symbol_name?: string | null
          token_estimate: number
        }
        Update: {
          analysis_id?: string
          chunk_kind?: string
          content_hash?: string
          created_at?: string
          end_line?: number
          id?: string
          language?: string
          organization_id?: string
          path?: string
          search?: unknown
          start_line?: number
          symbol_kind?: string | null
          symbol_name?: string | null
          token_estimate?: number
        }
        Relationships: [
          {
            foreignKeyName: "retrieval_chunks_analysis_id_organization_id_fkey"
            columns: ["analysis_id", "organization_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id", "organization_id"]
          },
          {
            foreignKeyName: "retrieval_chunks_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
        ]
      }
      course_outlines: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          mode: string
          outline: Json
          model: string
          content_hash: string
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          mode: string
          outline: Json
          model: string
          content_hash: string
          created_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          mode?: string
          outline?: Json
          model?: string
          content_hash?: string
          created_at?: string
        }
        Relationships: []
      }
      course_lessons: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          lesson_id: string
          module_id: string
          position: number
          status: string
          content: Json | null
          model: string | null
          content_hash: string | null
          findings: Json
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          lesson_id: string
          module_id: string
          position: number
          status?: string
          content?: Json | null
          model?: string | null
          content_hash?: string | null
          findings?: Json
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          lesson_id?: string
          module_id?: string
          position?: number
          status?: string
          content?: Json | null
          model?: string | null
          content_hash?: string | null
          findings?: Json
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      tutor_progress: {
        Row: {
          id: string
          organization_id: string
          user_id: string
          analysis_id: string
          level: string
          completed_lessons: string[]
          bookmarks: string[]
          quiz_results: Json
          weak_concepts: string[]
          last_result?: Json | null
          updated_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          user_id: string
          analysis_id: string
          level?: string
          completed_lessons?: string[]
          bookmarks?: string[]
          quiz_results?: Json
          weak_concepts?: string[]
          last_result?: Json | null
          updated_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          user_id?: string
          analysis_id?: string
          level?: string
          completed_lessons?: string[]
          bookmarks?: string[]
          quiz_results?: Json
          weak_concepts?: string[]
          last_result?: Json | null
          updated_at?: string
        }
        Relationships: []
      }
      verification_reports: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          content_kind: string
          content_ref: string
          status: string
          summary: Json
          report: Json
          attempts: number
          corrected: boolean
          model: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          content_kind: string
          content_ref: string
          status: string
          summary?: Json
          report: Json
          attempts?: number
          corrected?: boolean
          model?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          content_kind?: string
          content_ref?: string
          status?: string
          summary?: Json
          report?: Json
          attempts?: number
          corrected?: boolean
          model?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      user_neon_keys: {
        Row: { user_id: string; api_key_ciphertext: string; key_last4: string | null; created_at: string; updated_at: string }
        Insert: { user_id: string; api_key_ciphertext: string; key_last4?: string | null; created_at?: string; updated_at?: string }
        Update: { user_id?: string; api_key_ciphertext?: string; key_last4?: string | null; created_at?: string; updated_at?: string }
        Relationships: []
      }
      user_database_urls: {
        Row: { id: string; user_id: string; label: string | null; host: string | null; url_ciphertext: string; url_last4: string | null; active: boolean; created_at: string; updated_at: string }
        Insert: { id?: string; user_id: string; label?: string | null; host?: string | null; url_ciphertext: string; url_last4?: string | null; active?: boolean; created_at?: string; updated_at?: string }
        Update: { id?: string; user_id?: string; label?: string | null; host?: string | null; url_ciphertext?: string; url_last4?: string | null; active?: boolean; created_at?: string; updated_at?: string }
        Relationships: []
      }
      user_ai_credentials: {
        Row: {
          user_id: string
          api_key_ciphertext: string
          key_last4: string | null
          base_url: string | null
          model: string | null
          created_at: string
          updated_at: string
        }
        Insert: {
          user_id: string
          api_key_ciphertext: string
          key_last4?: string | null
          base_url?: string | null
          model?: string | null
          created_at?: string
          updated_at?: string
        }
        Update: {
          user_id?: string
          api_key_ciphertext?: string
          key_last4?: string | null
          base_url?: string | null
          model?: string | null
          created_at?: string
          updated_at?: string
        }
        Relationships: []
      }
      learn_lessons: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          position: number
          slug: string
          module: string
          title: string
          summary: string
          minutes: number
          nodes: Json
          edges: Json
          steps: Json
          code_path: string
          code_language: string
          code_source: string
          model: string
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          position: number
          slug: string
          module: string
          title: string
          summary: string
          minutes?: number
          nodes?: Json
          edges?: Json
          steps?: Json
          code_path: string
          code_language: string
          code_source: string
          model: string
          created_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          position?: number
          slug?: string
          module?: string
          title?: string
          summary?: string
          minutes?: number
          nodes?: Json
          edges?: Json
          steps?: Json
          code_path?: string
          code_language?: string
          code_source?: string
          model?: string
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "learn_lessons_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "learn_lessons_analysis_id_fkey"
            columns: ["analysis_id"]
            isOneToOne: false
            referencedRelation: "analyses"
            referencedColumns: ["id"]
          }
        ]
      }
      wiki_sections: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          section_path: string
          kind: string
          title: string
          body: string
          model: string
          content_hash: string
          citations: Json
          dropped_citations: number
          verification_status: string
          failed_claims: Json
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          section_path: string
          kind: string
          title: string
          body: string
          model: string
          content_hash: string
          citations?: Json
          dropped_citations?: number
          verification_status?: string
          failed_claims?: Json
          created_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          section_path?: string
          kind?: string
          title?: string
          body?: string
          model?: string
          content_hash?: string
          citations?: Json
          dropped_citations?: number
          verification_status?: string
          failed_claims?: Json
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "wiki_sections_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          }
        ]
      }
      wiki_generation_metrics: {
        Row: {
          id: string
          organization_id: string
          analysis_id: string
          run_key: string
          mode: string
          sections_generated: number
          relevant_templates: number
          cache_hits: number
          verification_passed: number
          verification_failed: number
          dropped_citations: number
          prompt_tokens: number
          completion_tokens: number
          wall_time_ms: number
          created_at: string
        }
        Insert: {
          id?: string
          organization_id: string
          analysis_id: string
          run_key: string
          mode: string
          sections_generated?: number
          relevant_templates?: number
          cache_hits?: number
          verification_passed?: number
          verification_failed?: number
          dropped_citations?: number
          prompt_tokens?: number
          completion_tokens?: number
          wall_time_ms?: number
          created_at?: string
        }
        Update: {
          id?: string
          organization_id?: string
          analysis_id?: string
          run_key?: string
          mode?: string
          sections_generated?: number
          relevant_templates?: number
          cache_hits?: number
          verification_passed?: number
          verification_failed?: number
          dropped_citations?: number
          prompt_tokens?: number
          completion_tokens?: number
          wall_time_ms?: number
          created_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "wiki_generation_metrics_organization_id_fkey"
            columns: ["organization_id"]
            isOneToOne: false
            referencedRelation: "organizations"
            referencedColumns: ["id"]
          }
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      prune_operational_data: {
        Args: { p_days?: number }
        Returns: Json
      }
      resource_report: {
        Args: { p_organization_id: string }
        Returns: Json
      }
      add_job_dependency: {
        Args: { p_depends_on_job_id: number; p_job_id: number }
        Returns: boolean
      }
      bump_wiki_metrics: {
        Args: {
          p_analysis_id: string
          p_organization_id: string
          p_prompt_tokens: number
          p_completion_tokens: number
          p_dropped_citations: number
          p_verification_passed: number
          p_verification_failed: number
          p_wall_time_ms: number
        }
        Returns: undefined
      }
      cancel_job: {
        Args: { p_msg_id: number }
        Returns: boolean
      }
      checkpoint_job: {
        Args: { p_checkpoint: Json; p_msg_id: number }
        Returns: boolean
      }
      claim_next_job: {
        Args: { p_job_types: string[]; p_lease_seconds?: number }
        Returns: {
          analysis_id: string
          attempts: number
          checkpoint: Json
          idempotency_key: string
          job_type: string
          max_attempts: number
          msg_id: number
          organization_id: string
          payload: Json
        }[]
      }
      complete_job: {
        Args: { p_msg_id: number; p_result?: Json }
        Returns: boolean
      }
      consume_token_budget: {
        Args: { p_daily_limit: number; p_provider: string; p_tokens: number }
        Returns: number
      }
      dead_letter_job: {
        Args: { p_msg_id: number; p_reason: string }
        Returns: number
      }
      enqueue_job: {
        Args: {
          p_analysis_id?: string
          p_delay_seconds?: number
          p_idempotency_key: string
          p_job_type: string
          p_max_attempts?: number
          p_organization_id: string
          p_payload: Json
          p_priority?: number
        }
        Returns: {
          deduplicated: boolean
          msg_id: number
        }[]
      }
      fail_job: {
        Args: { p_base_delay_seconds?: number; p_error: string; p_msg_id: number }
        Returns: {
          outcome: string
          retry_in_seconds: number
        }[]
      }
      heartbeat_job: {
        Args: { p_lease_seconds?: number; p_msg_id: number }
        Returns: boolean
      }
      insert_edges: {
        Args: { p_analysis_id: string; p_edges: Json }
        Returns: number
      }
      insert_file_roles: {
        Args: { p_analysis_id: string; p_roles: Json }
        Returns: number
      }
      insert_routes: {
        Args: { p_analysis_id: string; p_routes: Json }
        Returns: number
      }
      insert_symbols: {
        Args: { p_analysis_id: string; p_symbols: Json }
        Returns: number
      }
      insert_relationships: {
        Args: { p_analysis_id: string; p_relationships: Json }
        Returns: number
      }
      job_is_cancelled: {
        Args: { p_msg_id: number }
        Returns: boolean
      }
      record_token_usage: {
        Args: { p_provider: string; p_tokens: number }
        Returns: number
      }
      recover_stale_jobs: {
        Args: { p_grace_seconds?: number; p_limit?: number }
        Returns: {
          dead_lettered: number
          requeued: number
        }[]
      }
      requeue_job: {
        Args: { p_delay_seconds?: number; p_msg_id: number; p_reason?: string }
        Returns: boolean
      }
      replace_retrieval_chunks: {
        Args: { p_analysis_id: string; p_chunks: Json }
        Returns: number
      }
      schedule_cron_job: {
        Args: { p_command: string; p_name: string; p_schedule: string }
        Returns: undefined
      }
    }
    Enums: {
      analysis_stage: "fetch" | "select" | "parse" | "store"
      analysis_status: "queued" | "running" | "complete" | "failed"
      relationship_resolution: "resolved" | "possible" | "ambiguous" | "external" | "unresolved"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

export type Enums<T extends keyof Database["public"]["Enums"]> = Database["public"]["Enums"][T]
