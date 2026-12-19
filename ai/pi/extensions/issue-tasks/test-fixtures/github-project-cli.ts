interface ProjectRequest {
  readonly variables: {
    readonly project: string
  }
}

const mode = process.argv[2]
let input = ""
process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk: string) => {
  input += chunk
})
process.stdin.on("end", () => {
  if (mode === "hang") {
    process.stdout.write("ready\n")
    setInterval(() => {}, 1_000)
    return
  }

  const request = JSON.parse(input) as ProjectRequest
  const personal = request.variables.project === "PVT_kwHOAl_tIc4BpO1U"
  const field = (id: string, name: string, backing: string | null) => ({
    __typename: "ProjectV2Field",
    id,
    name,
    dataType: "NUMBER",
    isIssueField: backing !== null,
    issueField:
      backing === null ? null : { __typename: "IssueFieldNumber", id: backing },
  })
  const number = (id: string, value: number) =>
    personal
      ? {
          __typename: "ProjectV2ItemFieldNumberValue",
          field: { id },
          number: value,
        }
      : {
          __typename: "ProjectV2ItemIssueFieldValue",
          field: { id },
          issueFieldValue: { __typename: "IssueFieldNumberValue", value },
        }
  const priority = personal
    ? "PVTF_lAHOAl_tIc4BpO1UzhnrZvE"
    : "PVTF_lADOCA_DB84BkDqIzhnrbUw"
  const effort = personal
    ? "PVTF_lAHOAl_tIc4BpO1UzhnrY5k"
    : "PVTF_lADOCA_DB84BkDqIzhny3PM"

  process.stdout.write(
    JSON.stringify({
      data: {
        viewer: { id: "fixture-viewer-id", login: "0xgleb" },
        node: {
          __typename: "ProjectV2",
          id: request.variables.project,
          number: personal ? 4 : 12,
          owner: personal
            ? { __typename: "User", login: "0xgleb" }
            : { __typename: "Organization", login: "dataclique" },
          priorityField: field(
            priority,
            "Priority",
            personal ? null : "IFN_kgDOAu5Mmg",
          ),
          effortField: field(
            effort,
            "Effort",
            personal ? null : "IFN_kgDOAu7REw",
          ),
          statusField: {
            __typename: "ProjectV2SingleSelectField",
            id: personal
              ? "PVTSSF_lAHOAl_tIc4BpO1UzhnrYfs"
              : "PVTSSF_lADOCA_DB84BkDqIzhi1sHA",
            name: "Status",
            dataType: "SINGLE_SELECT",
            options: [
              {
                id: "47fc9ee4",
                name: personal ? "In progress" : "In Progress",
              },
            ],
          },
          items: {
            nodes: [
              {
                id: JSON.stringify(request),
                isArchived: false,
                content: {
                  __typename: "Issue",
                  id: "fixture-issue-node-id",
                  assignees: {
                    nodes: [],
                    totalCount: 0,
                    pageInfo: { hasNextPage: false, endCursor: null },
                  },
                  number: 7,
                  state: "OPEN",
                  repository: { nameWithOwner: "owner/repository" },
                },
                priority: number(priority, 2),
                effort: number(effort, 5),
                status: null,
              },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      },
    }),
    () => process.exit(0),
  )
})
