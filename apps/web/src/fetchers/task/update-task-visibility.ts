import { client } from "@kaneo/libs";
import { HttpError } from "@/lib/http-error";
import type { Visibility } from "@/types/task";

async function updateTaskVisibility(taskId: string, visibility: Visibility) {
  const response = await client.task.visibility[":id"].$put({
    param: { id: taskId },
    json: { visibility },
  });

  if (!response.ok) {
    throw await HttpError.fromResponse(response);
  }

  return response.json();
}

export default updateTaskVisibility;
