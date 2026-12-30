using Godot;

public partial class Hero : Node
{
    public override void _Ready()
    {
        try
        {
            Aim(null, 1);
        }
        catch (System.NullReferenceException) { }

        string weapon = null;
        Aim(weapon, 7);
    }

    private static void Aim(string weapon, int power)
    {
        int damage = power * 2;
        GD.Print(weapon.Length + damage);
    }
}
