import { useMutation, useQueryClient } from "@tanstack/react-query";
import updateTaskVisibility from "@/fetchers/task/update-task-visibility";
import {
  getBoardCacheVersion,
  markBoardCacheChanged,
} from "@/lib/board-cache-version";
import { updateBoardTaskCache } from "@/lib/update-board-task-cache";
import type Task from "@/types/task";
import type { Visibility } from "@/types/task";

type Variables = { task: Task; visibility: Visibility };

export function useUpdateTaskVisibility() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ task, visibility }: Variables) =>
      updateTaskVisibility(task.id, visibility),
    onMutate: async ({ task, visibility }: Variables) => {
      markBoardCacheChanged(queryClient, task.projectId, task.id);
      const queryKey = ["task", task.id];
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData(queryKey);
      queryClient.setQueryData<Task>(queryKey, (current) =>
        current ? { ...current, visibility } : current,
      );
      return {
        previous,
        version: getBoardCacheVersion(queryClient, task.projectId, task.id),
      };
    },
    onError: (_error, { task }, context) => {
      queryClient.setQueryData(["task", task.id], context?.previous);
    },
    onSuccess: (updated, { task }, context) => {
      updateBoardTaskCache(
        queryClient,
        task.projectId,
        task.id,
        { visibility: updated.visibility },
        context?.version,
      );
      // Setting internal cascades to subtask descendants; let the board
      // query refetch to pick up their changed visibility too.
      if (updated.cascadedTaskIds.length > 0) {
        void queryClient.invalidateQueries({
          queryKey: ["tasks", task.projectId],
        });
      }
    },
    onSettled: (_data, _error, { task }) => {
      queryClient.invalidateQueries({ queryKey: ["task", task.id] });
    },
  });
}
